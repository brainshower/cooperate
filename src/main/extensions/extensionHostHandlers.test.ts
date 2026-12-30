import { BRAND } from '../../shared/brand'
import { getWorkspaceInfo } from '../workspaceManager'
// =============================================================================
// Reverse-API dispatch (cate.* surface) — the methods the Kitchen Sink test
// extension drives end to end. Exercises dispatchCateInvoke, the single core
// shared by the webview-guest IPC path and the server-side COOPERATE_API reverse
// endpoint:
//
//   version / workspace.get / theme.get / ui.notify   — handled in main
//   storage.get|set|delete|keys|panel.get|panel.set   — backed by storage.ts
//   editor.openFile / canvas.createPanel / panel.setTitle — forwarded to a renderer
//   the not-enabled security gate + unknown methods   — rejected
//
// Collaborators are mocked; storage is a real in-memory fake so the round-trip
// the Kitchen Sink does (set then get) is asserted for real.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import path from 'path'
import fs from 'node:fs'
import { createInterruptStore, type InterruptStore } from '../interrupts/interruptStore'
import type { Actor } from '../../shared/types'
import { actorCapabilityStore } from '../actorCapabilityStore'

const checkAgentPanelClose = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined))
vi.mock('../agents/panelClose', () => ({ checkAgentPanelClose }))

const resolveWorkspaceTodoBoard = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ ok: true, board: null })))
vi.mock('../boards/todoBoardRuntime', () => ({ resolveWorkspaceTodoBoard }))
const clickedFiles = vi.hoisted(() => ({ notePanelLinkClick: vi.fn() }))
vi.mock('../ipc/clickedFiles', () => clickedFiles)

const interruptFixture = vi.hoisted(() => ({ store: undefined as InterruptStore | undefined }))
vi.mock('../interrupts/ipcInterrupts', async importOriginal => ({
  ...await importOriginal<typeof import('../interrupts/ipcInterrupts')>(),
  getInterruptStore: () => {
    if (!interruptFixture.store) throw new Error('No test interrupt store')
    return interruptFixture.store
  },
}))

// --- electron: only app is touched at module load (will-quit handler) --------
const { showMessageBox, ipcListeners, browserWindowFromWebContents } = vi.hoisted(() => ({
  showMessageBox: vi.fn(async () => ({ response: 0 })),
  ipcListeners: new Map<string, (...args: unknown[]) => void>(),
  browserWindowFromWebContents: vi.fn(),
}))
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: browserWindowFromWebContents },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => ipcListeners.set(channel, listener)),
  },
  app: { on: vi.fn() },
  dialog: { showMessageBox },
}))

// Agent runtime is a heavy singleton; stub it so importing cateApiHandlers
// stays light and cate.agent.* dispatch is observable.
const { openForExtension, sendForExtension, disposeForExtension, cancelForExtension } =
  vi.hoisted(() => ({
    openForExtension: vi.fn(async () => ({ sessionId: 'sess-1' })),
    sendForExtension: vi.fn(async () => ({ text: 'reply', message: { role: 'assistant' } })),
    disposeForExtension: vi.fn(async () => {}),
    cancelForExtension: vi.fn(async () => {}),
  }))
vi.mock('../../agent/main/codingManager', () => ({
  codingManager: { openForExtension, sendForExtension, disposeForExtension, cancelForExtension },
}))
const attachedChatForSession = vi.hoisted(() => vi.fn())
vi.mock('../../agent/main/attachedChats', () => ({ attachedChatForSession }))

// cate.ui.notify reuses the shared OS-notification path; spy on it + the setting.
const { showOsNotification, settings } = vi.hoisted(() => ({
  showOsNotification: vi.fn(),
  settings: {
    notificationsEnabled: true,
    cliEnabled: true,
    cliWorkspaceReadEnabled: true,
    cliBrowserReadEnabled: true,
    cliBrowserNavigateEnabled: true,
    cliBrowserControlEnabled: true,
    cliTerminalReadEnabled: true,
    cliTerminalInputEnabled: false,
    cliPanelReadEnabled: true,
    cliPanelControlEnabled: true,
    cliEditorReadEnabled: true,
    cliEditorControlEnabled: true,
    cliNotifyEnabled: true,
    cliAgentReadEnabled: true,
    cliAgentControlEnabled: true,
  },
}))
vi.mock('../ipc/notifications', () => ({ showOsNotification }))

// --- extension registry: enabled/known toggled per test via `state.enabled` ---
const state = vi.hoisted(() => ({
  enabled: true,
  scopes: ['storage', 'editor', 'canvas', 'theme', 'ui', 'workspace.read', 'panel'] as string[] | undefined,
}))
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    init: vi.fn(),
    refresh: vi.fn(async () => {}),
    getCatalogSources: vi.fn(() => ['https://example.test/catalog/index.json']),
    refreshCatalog: vi.fn(async () => ({ ok: true })),
    isKnown: () => true,
    isEnabled: () => state.enabled,
    getManifest: () => ({ id: 'cate.kitchensink', name: 'Kitchen Sink', panels: [{ id: 'main', label: 'Kitchen Sink' }], cateApi: state.scopes }),
  },
}))

// Heavy collaborators pulled in by the module's top-level imports — stubbed so
// importing cateApiHandlers doesn't drag in the proxy/server/IPC machinery.
const proxy = vi.hoisted(() => ({ getProxyUrlFor: vi.fn(), guestOnJoinedRoute: vi.fn(() => false), identityForGuestUrl: vi.fn(), guestOwnsPanel: vi.fn(() => true) }))
vi.mock('./proxyServer', () => proxy)
const serverManager = vi.hoisted(() => ({ leavePanel: vi.fn(), restart: vi.fn(async () => ({ ok: true })), disposeForWebContents: vi.fn(), onChange: vi.fn(() => () => {}) }))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: serverManager }))
// A joined server's own extensions (Always-On Server REQ-030): today's path unless a test says otherwise.
const joinedExtensions = vi.hoisted(() => ({
  openJoinedPanel: vi.fn(async (): Promise<unknown> => undefined),
  closeJoinedPanel: vi.fn(() => false),
  closeJoinedPanelsOf: vi.fn(),
  restartJoinedExtension: vi.fn(async (): Promise<unknown> => undefined),
  invokeOnServer: vi.fn(async (): Promise<unknown> => ({ error: 'not-enabled' })),
  subscribeOnServer: vi.fn(async (): Promise<unknown> => ({ error: 'not-enabled' })),
  unsubscribeJoinedGuest: vi.fn(),
  consentOnServer: vi.fn(async (): Promise<boolean> => true),
  joinedPanelName: vi.fn((): string | null => 'Server Notes'),
}))
vi.mock('../serve/joinedExtensions', () => joinedExtensions)
const { activeWindow, windowsById, windowPanelList, windowPanelListener, revealWindowPanel, upsertWindowPanel, removeWindowPanel } = vi.hoisted(() => ({
  activeWindow: { value: undefined as unknown },
  windowsById: new Map<number, unknown>(),
  windowPanelList: { value: [] as Array<{
    panelId: string
    type: string
    title?: string
    workspaceId?: string
    ownerWindowId: number
    filePath?: string
    url?: string
    name?: string
    artifactId?: string
    extensionItemId?: string
    workerIdentity?: { actorId: string; displayName: string }
    browserJar?: 'research' | 'authenticated'
    focused?: boolean
    codingAgentRunId?: string
    codingAgentOwnerPanelId?: string
    codingAgentStatus?: 'starting' | 'working' | 'waiting' | 'ready' | 'stopped' | 'failed'
  }> },
  windowPanelListener: { value: null as (() => void) | null },
  revealWindowPanel: vi.fn(() => true),
  upsertWindowPanel: vi.fn(),
  removeWindowPanel: vi.fn(),
}))
const focusWindow = vi.hoisted(() => vi.fn())
const focusedWindow = vi.hoisted(() => ({ value: undefined as unknown }))
const lastFocusedWindow = vi.hoisted(() => ({ value: undefined as unknown }))
const broadcastToAll = vi.hoisted(() => vi.fn())
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: () => activeWindow.value,
  getFocusedWindow: () => focusedWindow.value,
  // Context Service REQ-009 AC2 / REQ-030 AC2: the last-focused window of
  // either type, falling back to the active main window like the real one.
  getLastFocusedWindow: () => lastFocusedWindow.value ?? activeWindow.value,
  getWindow: (id: number) => windowsById.get(id),
  listWindows: () => [...windowsById.values()],
  getWindowType: (id: number) => windowsById.has(id) ? 'main' : undefined,
  focusWindow,
  broadcastToAll,
}))
vi.mock('../windowPanels', () => ({
  subscribeWindowPanelRemoved: vi.fn(() => () => {}),
  getWindowPanels: () => windowPanelList.value.map((panel) => ({
    workspaceId: 'ws-1',
    ...panel,
  })),
  subscribeWindowPanels: vi.fn((listener: () => void) => {
    windowPanelListener.value = listener
    return () => { windowPanelListener.value = null }
  }),
  revealWindowPanel,
  upsertWindowPanel,
  removeWindowPanel,
}))
const workspaceValidate = vi.hoisted(() => vi.fn(async (file: string) => file))
const externalAttachmentGrants = vi.hoisted(() => new Map<string, Record<string, string>>())
vi.mock('../externalAttachmentGrants', () => ({
  attachmentGrants: (actor: string) => externalAttachmentGrants.get(actor) ?? {},
  saveAttachmentGrants: (actor: string, files: Array<[string, string]>) => externalAttachmentGrants.set(actor, { ...externalAttachmentGrants.get(actor), ...Object.fromEntries(files) }),
}))
const workspaceRuntime = vi.hoisted(() => ({
  workspaceSearch: vi.fn(), workspaceRead: vi.fn(), workspaceStatus: vi.fn(), workspaceOutline: vi.fn(),
}))
vi.mock('../runtime/runtimeManager', async () => {
  const { parseLocator } = await import('../../shared/runtimeLocator')
  return { resolveLocator: (raw: string) => { const target = parseLocator(raw); return { ...target, runtime: { file: workspaceRuntime, validatePathStrict: workspaceValidate } } } }
})
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: vi.fn(() => ({ rootPath: '/ws/root' })) }))
// Which path a workspace's panels take (GAP-061): today's, unless a case says otherwise.
const extensionsPath = vi.hoisted(() => ({ of: vi.fn((_workspaceId?: string): 'own' | 'served' | 'unreachable' => 'own') }))
vi.mock('../serve/joinedExtensionsPath', () => ({ extensionsPathOf: extensionsPath.of }))
vi.mock('../settingsFile', () => ({
  getAllSettings: () => ({}),
  getSetting: (key: string) => (settings as Record<string, unknown>)[key],
}))
vi.mock('../themeBootCache', () => ({
  resolveActiveTheme: () => ({ id: 'dark-cold', type: 'dark', app: { 'editor-bg': '#111' }, terminal: { black: '#000' } }),
}))
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
vi.mock('../logger', () => ({ default: logger }))

const actorStore = vi.hoisted(() => ({
  whoami: vi.fn(),
  listActors: vi.fn(),
  listActiveActors: vi.fn(),
  actorForSession: vi.fn(),
  getActor: vi.fn(),
  renameSelf: vi.fn(),
  renameAsHuman: vi.fn(),
}))
vi.mock('../actorStore', () => ({ actorStore }))
const chatScope = vi.hoisted(() => ({
  chats: [] as Array<{ id: string; title: string; hidden?: boolean }>,
  calls: [] as unknown[][],
  agentSearch: true,
}))
const artifactHost = vi.hoisted(() => ({ run: undefined as undefined | ((operation: string, args: unknown, context: { recordAccess?: (value: { id: string; name: string }) => void }) => unknown) }))
vi.mock('../artifacts/artifactService', () => ({
  runArtifactHostOperation: async (_workspaceId: string, _caller: unknown, operation: string, args: unknown, context: { recordAccess?: (value: { id: string; name: string }) => void }) => artifactHost.run!(operation, args, context),
}))
const artifactScope = vi.hoisted(() => ({ artifacts: [] as Array<{ id: string; label: string; folder?: string }> }))
vi.mock('../search/artifactSearchScope', async importOriginal => ({
  ...await importOriginal<typeof import('../search/artifactSearchScope')>(),
  artifactSearchScope: async () => artifactScope.artifacts,
}))
vi.mock('../search/chatSearchScope', async importOriginal => ({
  ...await importOriginal<typeof import('../search/chatSearchScope')>(),
  chatSearchScope: async (...args: unknown[]) => { chatScope.calls.push(args); return chatScope.chats },
}))
vi.mock('../workspaceConfigStore', async importOriginal => ({
  ...await importOriginal<typeof import('../workspaceConfigStore')>(),
  getWorkspaceConfig: () => ({ chats: { agentSearch: chatScope.agentSearch } }),
}))
vi.mock('../agents/agentHistoryRuntime', async () => {
  const { createAgentHistory } = await import('../agents/agentHistory')
  return { agentHistory: createAgentHistory() }
})
const actorOperations = vi.hoisted(() => ({
  listActors: vi.fn(),
  listCapabilities: vi.fn(),
  status: vi.fn(),
  actorHistory: vi.fn(),
  requireSpawn: vi.fn(),
  requireTerminate: vi.fn(),
}))
vi.mock('../actorOperations', () => ({ actorOperations }))
// The extension data service, as the host hands calls to it: what it was asked, and by whom.
const extensionDataCalls = vi.hoisted(() => [] as Array<{ kind: 'data' | 'extension'; host: Record<string, unknown>; command: string; args: unknown }>)
// What the next `extension` operation answers instead of the default; a function throws or answers per call.
const extensionAnswer = vi.hoisted(() => ({ next: undefined as undefined | (() => unknown) }))
const extensionPanelItems = vi.hoisted(() => ({ byId: new Map<string, { id: string; name: string; kind: string }>(), asked: [] as Array<[string, string]>, fails: false }))
// A joined workspace's record links (REQ-030, mirroring step 5): what the server path was asked; `answer` undefined = not joined.
const joinedLinks = vi.hoisted(() => ({ asked: [] as unknown[][], answer: undefined as unknown }))
vi.mock('../extensionData/extensionDataService', () => ({
  PANEL_HOST_METHODS: ['cate.panel.attach', 'cate.panel.context', 'cate.panel.ready'],
  runDataHostOperation: async (host: Record<string, unknown>, command: string, args: unknown) => { extensionDataCalls.push({ kind: 'data', host, command, args }); return { reached: `data.${command}` } },
  runExtensionHostOperation: async (host: Record<string, unknown>, command: string, args: unknown) => {
    extensionDataCalls.push({ kind: 'extension', host, command, args })
    const answer = extensionAnswer.next
    extensionAnswer.next = undefined
    return answer ? answer() : { reached: `extension.${command}` }
  },
  runPanelHostOperation: async () => ({ item: null, record: null, readOnly: null }),
  openJoinedRecordLink: async (...args: unknown[]) => { joinedLinks.asked.push(args); return joinedLinks.answer },
  // The items extension panels show, by id; one that is not here was deleted.
  panelListItem: async (workspaceId: string, itemId: string) => {
    extensionPanelItems.asked.push([workspaceId, itemId])
    if (extensionPanelItems.fails) throw new Error('registry unreadable')
    return extensionPanelItems.byId.get(itemId) ?? null
  },
}))
vi.mock('../panelVisibility', () => ({
  wouldSee: vi.fn(() => true),
  actorWouldSeePanel: vi.fn((actor: { kind?: string } | undefined, panel: { type?: string; browserJar?: string }) => !(
    panel.type === 'browser' && panel.browserJar === 'authenticated' && actor?.kind !== 'human'
  )),
  runPanelGates: vi.fn((
    actor: { kind?: string } | undefined,
    panel: { type?: string; browserJar?: string },
    action: 'read' | 'target' | 'write',
    checkClaim: () => unknown,
  ) => {
    if (panel.type === 'browser' && panel.browserJar === 'authenticated' && actor?.kind !== 'human') {
      return { visible: false, claimRejection: null }
    }
    return { visible: true, claimRejection: action === 'write' ? checkClaim() : null }
  }),
}))

// In-memory storage fake mirroring ExtensionStorage's contract.
const { kv, panelKv, storageAsked, storageListeners } = vi.hoisted(() => ({
  kv: new Map<string, unknown>(),
  /** Who follows the storage's changes. */
  storageListeners: new Set<() => void>(),
  panelKv: new Map<string, Map<string, unknown>>(),
  /** Which (extension, workspace) each storage was opened for. */
  storageAsked: [] as Array<[string, string]>,
}))
vi.mock('./storage', () => ({
  getExtensionStorage: (extensionId: string, workspaceId: string) => (storageAsked.push([extensionId, workspaceId]), {
    get: (k: string) => kv.get(k),
    set: (k: string, v: unknown) => { kv.set(k, v) },
    delete: (k: string) => { kv.delete(k) },
    keys: () => [...kv.keys()],
    panelGet: (pid: string, k: string) => panelKv.get(pid)?.get(k),
    panelSet: (pid: string, k: string, v: unknown) => {
      if (!panelKv.has(pid)) panelKv.set(pid, new Map())
      panelKv.get(pid)!.set(k, v)
    },
    onChange: (listener: () => void) => { storageListeners.add(listener); return () => { storageListeners.delete(listener) } },
  }),
}))

// Main's record of coding-agent runs (workspaceModel/codingAgentRuns.ts), stood in for: these tests are of the dispatch's gates and routing.
const codingAgents = vi.hoisted(() => ({
  load: vi.fn(async () => {}),
  panelOfRun: vi.fn((..._args: unknown[]): string | undefined => undefined),
  answer: vi.fn(async (..._args: unknown[]): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> => ({ ok: true, result: null })),
}))
vi.mock('../workspaceModel/windowless', async importOriginal => ({ ...(await importOriginal<object>()), codingAgents }))
// Who has unsaved edits in a close no person makes, while a joined screen holds control (GAP-039).
const unattended = vi.hoisted(() => ({ holders: [] as string[], asked: [] as Array<[string, string[]]> }))
vi.mock('../workspaceModel/appControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  unattendedCloseHolders: (workspaceId: string, panelIds: string[]) => { unattended.asked.push([workspaceId, [...panelIds].sort()]); return unattended.holders },
}))

/** Main's answer to a create: the window draws it, as with a window open. */
const createDrawnByWindow = async (_ws: unknown, _owner: unknown, _name: unknown, args: unknown, ctx: unknown) =>
  (await (ctx as { createInWindow: (a: unknown) => Promise<{ ok: true; result: unknown } | { ok: false; error: string } | null> }).createInWindow(args))!

import {
  authorizeCateInvoke,
  dispatchCateInvoke,
  forwardToOwner,
  forwardTimeoutMs,
  invokeForScreen,
  keepScreenConsent,
  registerExtensionHandlers,
  subscribeForScreen,
  requiredScopeFor,
  withoutWireCreator,
  stopCodingAgentsForMission,
  TERMINAL_INPUT_DISABLED,
  TERMINAL_READ_DISABLED,
  BROWSER_CONTROL_DISABLED,
  BROWSER_READ_DISABLED,
  type InvokeScope,
} from './extensionHostHandlers'
import {
  CLI_ACCESS_LEVELS,
  CLI_PERMISSIONS,
  cliPermissionCellByKey,
  cliPermissionCellFor,
  cliPermissionDenied,
  cliPermissionForMethod,
} from '../../shared/cliPermissions'
import { cliText } from '../../shared/i18n/cliText'
import { CATE_AGENT_GRANTED_SCOPES, GRANTED_SCOPES } from './workspaceHostApi'
// Imported once with the handlers: a later test resets the module graph (vi.resetModules).
import { sendToPanels } from './panelEvents'
import { agentHistory } from '../agents/agentHistoryRuntime'
import { VoiceSelectionDelivery } from '../voice/voiceSelection'
import { encodePromptedText, type ContextEnvelope } from '../../shared/contextCapture'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

const EXT = 'cate.kitchensink'
const WS = 'ws-1'
const PANEL = 'panel-1'

function scope(forward: InvokeScope['forward'] = vi.fn()): InvokeScope {
  return { extensionId: EXT, workspaceId: WS, panelId: PANEL, forward }
}

function claimedScope(base: InvokeScope): InvokeScope {
  return { ...base, actorId: 'human:test', checkPanelClaim: () => null }
}

beforeEach(() => {
  focusedWindow.value = undefined
  checkAgentPanelClose.mockReset().mockResolvedValue(undefined)
  unattended.holders = []
  unattended.asked = []
  state.enabled = true
  state.scopes = ['storage', 'editor', 'canvas', 'theme', 'ui', 'workspace.read', 'panel']
  settings.notificationsEnabled = true
  settings.cliEnabled = true
  settings.cliBrowserReadEnabled = true
  settings.cliBrowserControlEnabled = true
  settings.cliTerminalReadEnabled = true
  settings.cliTerminalInputEnabled = false
  settings.cliPanelReadEnabled = true
  settings.cliPanelControlEnabled = true
  settings.cliEditorReadEnabled = true
  settings.cliEditorControlEnabled = true
  settings.cliNotifyEnabled = true
  settings.cliAgentReadEnabled = true
  settings.cliAgentControlEnabled = true
  actorStore.whoami.mockReset()
  actorStore.listActors.mockReset()
  actorStore.listActiveActors.mockReset()
  actorStore.actorForSession.mockReset()
  attachedChatForSession.mockReset()
  actorStore.getActor.mockReset()
  actorStore.getActor.mockImplementation((actorId: string) => actorId === 'human:test'
    ? { id: actorId, displayName: 'Test Human', kind: 'human' }
    : undefined)
  actorStore.renameSelf.mockReset()
  actorStore.renameAsHuman.mockReset()
  actorOperations.listActors.mockReset()
  actorOperations.listActors.mockImplementation((caller: { id: string }) => (
    actorStore.listActiveActors().map((actor: { id: string }) => (
      actor.id === caller.id ? { ...actor, isSelf: true } : actor
    ))
  ))
  activeWindow.value = undefined
  windowsById.clear()
  windowPanelList.value = []
  windowPanelListener.value = null
  revealWindowPanel.mockClear()
  revealWindowPanel.mockReturnValue(true)
  removeWindowPanel.mockClear()
  upsertWindowPanel.mockReset()
  kv.clear()
  panelKv.clear()
  showOsNotification.mockClear()
  logger.warn.mockClear()
  showMessageBox.mockClear()
  showMessageBox.mockResolvedValue({ response: 0 })
  openForExtension.mockClear()
  openForExtension.mockResolvedValue({ sessionId: 'sess-1' })
  sendForExtension.mockClear()
  sendForExtension.mockResolvedValue({ text: 'reply', message: { role: 'assistant' } })
  disposeForExtension.mockClear()
  cancelForExtension.mockClear()
})

describe('dispatchCateInvoke — Kitchen Sink reverse API', () => {
  it('T-U-3.2.15 includes the actor in the exact host-forward wire payload', async () => {
    const send = vi.fn((..._args: unknown[]) => { throw new Error('closed for test') })
    const actor = { id: 'agent:a', displayName: 'Agent A', kind: 'agent' as const, color: '#d05c5c' }
    await forwardToOwner({ send } as never, {
      extensionId: EXT, workspaceId: WS, panelId: PANEL,
      method: 'cate.browser.click', args: { ref: '@s1e1' }, actor,
    })
    expect(send).toHaveBeenCalledWith(expect.any(String), {
      requestId: expect.any(String), workspaceId: WS, panelId: PANEL, extensionId: EXT,
      method: 'cate.browser.click', args: { ref: '@s1e1' }, actor,
    })
  })

  it('a command forwarded to a main window still restoring its session waits for it, then reaches it; a window that never says so is sent to after the limit (REQ-007, GAP-012)', async () => {
    const { expectRestore, restored, whileRestoring } = await import('../windows/windowRestored')
    const owner = { id: 90_001, send: vi.fn((..._args: unknown[]) => { throw new Error('closed for test') }), once: vi.fn() }
    expectRestore(owner)
    const result = forwardToOwner(owner as never, { extensionId: EXT, workspaceId: WS, panelId: PANEL, method: 'cate.canvas.createPanel', args: { type: 'terminal' } })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(owner.send, 'nothing is sent while the window restores').not.toHaveBeenCalled()
    restored(owner.id)
    expect(await result).toEqual({ error: 'no-owner', method: 'cate.canvas.createPanel' })
    expect(owner.send).toHaveBeenCalledTimes(1)
    // Restored: later forwards go at once.
    expect(whileRestoring(owner.id)).toBeUndefined()

    // A window whose renderer never reports: the wait ends at the limit.
    const silent = { id: 90_002, once: vi.fn() }
    expectRestore(silent)
    const started = Date.now()
    await whileRestoring(silent.id, 30)
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
    expect(whileRestoring(silent.id)).toBeUndefined()
    // A window closed while restoring ends the wait too.
    const closing = { id: 90_003, once: vi.fn() }
    expectRestore(closing)
    const waiting = whileRestoring(closing.id)!
    ;(closing.once.mock.calls[0][1] as () => void)()
    await waiting
  })

  it('reports the API version for feature detection', async () => {
    expect(await dispatchCateInvoke(scope(), 'cate.version', undefined)).toBe(9)
  })

  it('resolves the workspace root from the locator', async () => {
    const res = await dispatchCateInvoke(scope(), 'cate.workspace.get', undefined)
    expect(res).toEqual({ rootPath: '/ws/root', branch: null, worktree: null })
  })

  it('returns the active theme tokens', async () => {
    const res = (await dispatchCateInvoke(scope(), 'cate.theme.get', undefined)) as { id: string; type: string; app: Record<string, string> }
    expect(res.id).toBe('dark-cold')
    expect(res.type).toBe('dark')
    expect(res.app['editor-bg']).toBe('#111')
  })

  it('shows an OS notification for ui.notify via the shared path, titled with the extension name', async () => {
    const res = await dispatchCateInvoke(scope(), 'cate.ui.notify', { message: 'hi', level: 'info' })
    expect(res).toEqual({ ok: true })
    expect(showOsNotification).toHaveBeenCalledTimes(1)
    expect(showOsNotification).toHaveBeenCalledWith({ title: 'Kitchen Sink', body: 'hi', onClick: expect.any(Function) })
  })

  it('suppresses ui.notify when the user disabled notifications', async () => {
    settings.notificationsEnabled = false
    const res = await dispatchCateInvoke(scope(), 'cate.ui.notify', { message: 'hi' })
    expect(res).toEqual({ ok: true })
    expect(showOsNotification).not.toHaveBeenCalled()
  })

  it('round-trips extension-scoped storage (set then get), the Kitchen Sink autosave path', async () => {
    expect(await dispatchCateInvoke(scope(), 'cate.storage.set', { key: 'kitchensink:notes', value: 'hello' })).toEqual({ ok: true })
    expect(await dispatchCateInvoke(scope(), 'cate.storage.get', { key: 'kitchensink:notes' })).toBe('hello')
    expect(await dispatchCateInvoke(scope(), 'cate.storage.keys', undefined)).toEqual(['kitchensink:notes'])
    expect(await dispatchCateInvoke(scope(), 'cate.storage.delete', { key: 'kitchensink:notes' })).toEqual({ ok: true })
    expect(await dispatchCateInvoke(scope(), 'cate.storage.get', { key: 'kitchensink:notes' })).toBeUndefined()
  })

  it('round-trips panel-scoped storage isolated to the calling panel', async () => {
    await dispatchCateInvoke(scope(), 'cate.storage.panel.set', { key: 'scroll', value: 42 })
    expect(await dispatchCateInvoke(scope(), 'cate.storage.panel.get', { key: 'scroll' })).toBe(42)
    // A different panel id sees nothing.
    const other: InvokeScope = { extensionId: EXT, workspaceId: WS, panelId: 'panel-2', forward: vi.fn() }
    expect(await dispatchCateInvoke(other, 'cate.storage.panel.get', { key: 'scroll' })).toBeUndefined()
  })

  it.each([
    ['cate.editor.openFile', { path: 'package.json' }],
    ['cate.canvas.createPanel', { type: 'extension', extensionPanelId: 'main' }],
    ['cate.panel.setTitle', { title: 'Renamed' }],
    ['cate.panel.list', {}],
  ])('forwards %s to the owning renderer', async (method, args) => {
    const forward = vi.fn(async () => ({ panelId: 'new' }))
    const res = await dispatchCateInvoke(scope(forward), method, args)
    expect(forward).toHaveBeenCalledTimes(1)
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({
      method,
      args: expect.objectContaining(args),
      extensionId: EXT,
      workspaceId: WS,
      panelId: PANEL,
    }))
    expect(res).toEqual({ panelId: 'new' })
  })

  it('T-U-3.2.20 leaves an unrelated actor-less forward payload exactly unchanged', async () => {
    const forward = vi.fn(async () => ({ panelId: 'new' }))
    await dispatchCateInvoke(scope(forward), 'cate.editor.openFile', { path: 'package.json' })
    expect(forward).toHaveBeenCalledWith({
      extensionId: EXT,
      workspaceId: WS,
      panelId: PANEL,
      method: 'cate.editor.openFile',
      args: { path: 'package.json' },
    })
  })

  it.each([['editor', '/ws/root/note.md'], ['document', '/ws/root/report.pdf']])('T-U-035 T-U-078 records an opened %s before the debounced panel report', async (type, filePath) => {
    const actor = { id: `pi:open-${type}`, kind: 'agent', host: 'pi', workspaceId: WS, displayName: 'File opener' } as Actor
    actorStore.actorForSession.mockReturnValue(actor)
    activeWindow.value = { id: 9, isDestroyed: () => false }
    upsertWindowPanel.mockImplementationOnce((ownerWindowId, panel) => {
      windowPanelList.value.push({ ...panel, ownerWindowId })
    })
    const forward = vi.fn(async () => ({ panelId: `opened-${type}`, filePath, type }))
    expect(windowPanelList.value).toEqual([])
    await dispatchCateInvoke({ ...scope(forward), caller: 'cate-agent', actorSessionKey: 'open-session', grantedScopes: ['editor'] }, 'cate.editor.openFile', { path: filePath })
    expect(agentHistory.get(actor.id).resources).toEqual([expect.objectContaining({
      key: `panel:opened-${type}`, panelId: `opened-${type}`, type, filePath,
      name: type === 'editor' ? 'note.md' : 'report.pdf', open: true, live: undefined,
    })])
  })

  it('records the calling agent as the creator of a panel it opens a file into', async () => {
    activeWindow.value = { id: 9, isDestroyed: () => false }
    const forward = vi.fn(async () => ({ panelId: 'opened-pdf', filePath: '/ws/root/report.pdf', type: 'document', created: true }))
    await dispatchCateInvoke({ ...scope(forward), caller: 'terminal', actorId: 'pi:opener' }, 'cate.editor.openFile', { path: 'report.pdf' })
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({
      method: 'cate.editor.openFile', args: { path: 'report.pdf', creatorActorId: 'pi:opener' },
    }))
    expect(upsertWindowPanel).toHaveBeenCalledWith(9, expect.objectContaining({
      panelId: 'opened-pdf', type: 'document', filePath: '/ws/root/report.pdf', creatorActorId: 'pi:opener',
    }))
  })

  it('leaves the row of an already open panel an agent only reveals', async () => {
    activeWindow.value = { id: 9, isDestroyed: () => false }
    windowPanelList.value = [{ panelId: 'ed-1', type: 'editor', workspaceId: WS, ownerWindowId: 9 }]
    const forward = vi.fn(async () => ({ panelId: 'ed-1', filePath: '/ws/root/a.ts', type: 'editor' }))
    await dispatchCateInvoke({ ...scope(forward), caller: 'terminal', actorId: 'pi:opener' }, 'cate.editor.openFile', { path: 'a.ts' })
    expect(upsertWindowPanel).not.toHaveBeenCalled()
  })

  it('records no creator on the row of a file opened with no calling actor', async () => {
    activeWindow.value = { id: 9, isDestroyed: () => false }
    const forward = vi.fn(async () => ({ panelId: 'opened-md', filePath: '/ws/root/note.md', type: 'editor', created: true }))
    await dispatchCateInvoke(scope(forward), 'cate.editor.openFile', { path: 'note.md' })
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({ args: { path: 'note.md' } }))
    expect(upsertWindowPanel).toHaveBeenCalledWith(9, expect.not.objectContaining({ creatorActorId: expect.anything() }))
  })

  it('registers a created panel immediately for a follow-up targeted command', async () => {
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { send: vi.fn() } }
    const forward = vi.fn(async () => ({ panelId: 'fresh-browser' }))

    expect(await dispatchCateInvoke(
      scope(forward),
      'cate.canvas.createPanel',
      { type: 'browser', url: 'https://example.test' },
    )).toEqual({ panelId: 'fresh-browser' })

    expect(upsertWindowPanel).toHaveBeenCalledWith(9, {
      panelId: 'fresh-browser',
      type: 'browser',
      title: 'https://example.test',
      workspaceId: WS,
      url: 'https://example.test',
      focused: false,
    })
  })

  it('rejects unknown methods as unsupported', async () => {
    expect(await dispatchCateInvoke(scope(), 'cate.bogus.method', undefined)).toEqual({ error: 'unsupported', method: 'cate.bogus.method' })
  })

  it('evicts a successfully closed panel from the cross-window union immediately', async () => {
    // Without eviction the debounced report keeps serving the stale row to
    // panel.list, so a close-then-verify caller reads the panel as still open.
    const forward = vi.fn(async () => ({ ok: true }))
    windowPanelList.value = [{ panelId: 'p1', type: 'editor', ownerWindowId: 1 }]
    await dispatchCateInvoke(claimedScope(scope(forward)), 'cate.panel.close', { panelId: 'p1' })
    expect(removeWindowPanel).toHaveBeenCalledWith('p1')
  })

  describe('T-I-23.3.30 a close no person makes, a joined screen in control (GAP-039)', () => {
    beforeEach(() => { unattended.holders = []; unattended.asked = [] })

    it('a screen\'s unsaved edits in the panel, or on a canvas being closed, refuse it, naming the screens; no window is asked', async () => {
      const forward = vi.fn(async () => ({ ok: true }))
      activeWindow.value = { id: 9, isDestroyed: () => false }
      windowPanelList.value = [
        { panelId: 'canvas-1', type: 'canvas', ownerWindowId: 1 },
        { panelId: 'ed-1', type: 'editor', ownerWindowId: 1, parentCanvasId: 'canvas-1' },
        { panelId: 'ed-2', type: 'editor', ownerWindowId: 1 },
      ] as never
      unattended.holders = ['Joining Copy', 'Server Copy']
      expect(await dispatchCateInvoke(claimedScope(scope(forward)), 'cate.panel.close', { panelId: 'canvas-1' })).toEqual({
        ok: false, error: 'unsaved-elsewhere', code: 'unsaved-elsewhere', panelId: 'canvas-1',
        message: 'Joining Copy and Server Copy have unsaved edits in this panel, and nobody here can be asked, so it stays open. Save or close it on those screens first.',
      })
      expect(unattended.asked, 'the canvas and what is on it, nothing else').toEqual([[WS, ['canvas-1', 'ed-1']]])
      expect(forward, 'no window was asked to close it').not.toHaveBeenCalled()
      expect(removeWindowPanel).not.toHaveBeenCalled()
    })

    it('nobody has unsaved edits in it: the close goes to its window as before', async () => {
      const forward = vi.fn(async () => ({ ok: true }))
      activeWindow.value = { id: 9, isDestroyed: () => false }
      windowPanelList.value = [{ panelId: 'ed-2', type: 'editor', ownerWindowId: 1 }] as never
      expect(await dispatchCateInvoke(claimedScope(scope(forward)), 'cate.panel.close', { panelId: 'ed-2' })).toEqual({ ok: true })
      expect(forward).toHaveBeenCalledOnce()
      expect(unattended.asked).toEqual([[WS, ['ed-2']]])
    })

    it('a joined screen\'s own call is that screen\'s, not refused here', async () => {
      const forward = vi.fn(async () => ({ ok: true }))
      activeWindow.value = { id: 9, isDestroyed: () => false }
      windowPanelList.value = [{ panelId: 'ed-2', type: 'editor', ownerWindowId: 1 }] as never
      unattended.holders = ['Server Copy']
      const answer = await dispatchCateInvoke({ ...claimedScope(scope(forward)), screen: { screenId: 'joining' } } as never, 'cate.panel.close', { panelId: 'ed-2' })
      expect(answer).not.toMatchObject({ code: 'unsaved-elsewhere' })
      expect(unattended.asked).toEqual([])
    })
  })

  it('does not evict when the close is rejected (dirty-gate cancel)', async () => {
    const forward = vi.fn(async () => ({ error: 'close-cancelled' }))
    windowPanelList.value = [{ panelId: 'p1', type: 'editor', ownerWindowId: 1 }]
    await dispatchCateInvoke(claimedScope(scope(forward)), 'cate.panel.close', { panelId: 'p1' })
    expect(removeWindowPanel).not.toHaveBeenCalled()
  })

  it('panel.list merges immediate local rows with detached-window rows', async () => {
    windowPanelList.value = [{
      panelId: 'detached-browser',
      type: 'browser',
      title: 'Docs',
      workspaceId: WS,
      ownerWindowId: 2,
      url: 'https://docs.example/',
      focused: true,
    }]
    const forward = vi.fn(async () => [
      { panelId: 'local-editor', type: 'editor', title: 'a.ts', focused: false, filePath: '/ws/root/a.ts' },
    ])

    expect(await dispatchCateInvoke(scope(forward), 'cate.panel.list', {})).toEqual([
      { panelId: 'local-editor', type: 'editor', title: 'a.ts', focused: false, filePath: '/ws/root/a.ts' },
      {
        panelId: 'detached-browser', type: 'browser', title: 'Docs', focused: true,
        url: 'https://docs.example/', name: undefined, owner: null,
        creatorActorId: undefined, browserJar: undefined,
      },
    ])
  })

  it('T-U-2.4.06 agent panel listings omit authenticated panels', async () => {
    const caller = { id: 'agent:codex:a', displayName: 'Agent A', kind: 'agent' }
    actorStore.actorForSession.mockReturnValue(caller)
    const forward = vi.fn(async () => [
      { panelId: 'auth-1', type: 'browser', browserJar: 'authenticated', title: 'Account' },
      { panelId: 'research-1', type: 'browser', browserJar: 'research', title: 'Docs' },
    ])
    const rows = await dispatchCateInvoke(
      { ...scope(forward), caller: 'terminal', actorId: caller.id, actorSessionKey: 'agent-session' },
      'cate.panel.list',
      {},
    ) as Array<{ panelId: string }>
    expect(rows.map((row) => row.panelId)).toEqual(['research-1'])
  })

  it('T-U-12.D5.04 cate.board.todo reaches the to-do resolver; it creates unless the caller only asks', async () => {
    const caller = { id: 'cate-agent:ws:cate-direct:c1', displayName: 'Ada', kind: 'agent' }
    actorStore.actorForSession.mockReturnValue(caller)
    const agentScope = { ...scope(), caller: 'cate-agent' as const, actorId: caller.id, actorSessionKey: 'cate-agent:ws:cate-direct:c1', grantedScopes: ['coding-agent'] }
    await dispatchCateInvoke(agentScope, 'cate.board.todo', {})
    await dispatchCateInvoke(agentScope, 'cate.board.todo', { create: false })
    expect(resolveWorkspaceTodoBoard.mock.calls).toEqual([
      [WS, { actor: caller, sessionKey: agentScope.actorSessionKey }, { create: true, originPanelId: 'panel-1' }],
      [WS, { actor: caller, sessionKey: agentScope.actorSessionKey }, { create: false, originPanelId: 'panel-1' }],
    ])
  })

  it('AUX-2.4.02 human panel listings retain authenticated panels', async () => {
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' }
    actorStore.actorForSession.mockReturnValue(human)
    const forward = vi.fn(async () => [
      { panelId: 'auth-1', type: 'browser', browserJar: 'authenticated', title: 'Account' },
      { panelId: 'research-1', type: 'browser', browserJar: 'research', title: 'Docs' },
    ])
    const rows = await dispatchCateInvoke(
      { ...scope(forward), caller: 'first-party', actorId: human.id, actorSessionKey: 'human:process' },
      'cate.panel.list',
      {},
    ) as Array<{ panelId: string }>
    expect(rows.map((row) => row.panelId)).toEqual(['auth-1', 'research-1'])
  })

  it('panel.focus routes a detached panel through the cross-window revealer', async () => {
    windowPanelList.value = [{ panelId: 'detached', type: 'editor', workspaceId: WS, ownerWindowId: 2 }]

    expect(await dispatchCateInvoke(scope(), 'cate.panel.focus', { panelId: 'detached' })).toEqual({ ok: true })
    expect(revealWindowPanel).toHaveBeenCalledWith('detached')
  })

  it('show brings a visible panel forward and does not claim to show an unknown subtarget', async () => {
    registerExtensionHandlers()
    windowPanelList.value = [{ panelId: 'detached', type: 'editor', workspaceId: WS, ownerWindowId: 2 }]
    const send = vi.fn((_channel: string, payload: { requestId: string; args: { itemId?: string } }) => {
      ipcListeners.get('cate:hostActionReply')?.({}, { requestId: payload.requestId, ok: true, result: { ok: true, panelShown: true, targetShown: !payload.args.itemId } })
    })
    windowsById.set(2, { isDestroyed: () => false, webContents: { id: 2, send } })
    const agent = { ...scope(), caller: 'cate-agent' as const, grantedScopes: ['panel'] }
    expect(await dispatchCateInvoke(agent, 'cate.show', { kind: 'panel', id: 'detached' })).toMatchObject({ ok: true, panelShown: true, targetShown: true })
    expect(await dispatchCateInvoke(agent, 'cate.show', { kind: 'panel', id: 'detached', itemId: 'unknown' })).toMatchObject({ panelShown: true, targetShown: false })
    expect(send).toHaveBeenCalled()
    expect(await dispatchCateInvoke(agent, 'cate.show', { kind: 'panel', id: 'gone' })).toMatchObject({ ok: false, code: 'no-such-panel' })
    expect(await dispatchCateInvoke(agent, 'cate.show', { kind: 'browser', id: 'detached', itemId: '@s1e1' })).toMatchObject({ ok: false, code: 'not-browser' })
    expect(await dispatchCateInvoke(agent, 'cate.show', { kind: 'terminal', id: 'detached', itemId: 'needle' })).toMatchObject({ ok: false, code: 'not-terminal' })
    expect(await dispatchCateInvoke(scope(), 'cate.show', { kind: 'panel', id: 'detached' })).toMatchObject({ error: 'first-party-only' })
  })

  it('show forwards a PDF page and validates page targets', async () => {
    const forward = vi.fn(async () => ({ panelId: 'pdf-1', filePath: '/workspace/report.pdf', type: 'document' }))
    const agent = { ...scope(forward), caller: 'cate-agent' as const, grantedScopes: ['panel', 'editor'] }
    await dispatchCateInvoke(agent, 'cate.show', { kind: 'file', id: 'report.pdf', page: 3 })
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({ method: 'cate.editor.openFile', args: expect.objectContaining({ path: 'report.pdf', page: 3 }) }))
    for (const args of [{ kind: 'file', id: 'report.pdf', page: 0 }, { kind: 'file', id: 'notes.md', page: 1 }, { kind: 'panel', id: 'pdf-1', page: 1 }, { kind: 'file', id: 'report.pdf', page: 1, line: 1 }]) {
      expect(await dispatchCateInvoke(agent, 'cate.show', args)).toMatchObject({ ok: false, code: 'bad-args' })
    }
  })

  it('offers an agent reveal in the focused window and executes only its newest action on click', async () => {
    const { APPLY_PANEL_ACTION, CATE_HOST_FORWARD_REPLY, OFFER_PANEL_ACTION } = await import('../../shared/ipc-channels')
    registerExtensionHandlers()
    windowPanelList.value = [{ panelId: 'target', type: 'artifact', workspaceId: WS, ownerWindowId: 2 }]
    const offers: string[] = []
    focusedWindow.value = { webContents: { id: 1, isDestroyed: () => false, send: (_: string, payload: {
      requestId: string; method: string; args: { token: string }
    }) => {
      expect(payload.method).toBe(OFFER_PANEL_ACTION)
      offers.push(payload.args.token)
      ipcListeners.get(CATE_HOST_FORWARD_REPLY)!({ sender: { id: 1 } }, { requestId: payload.requestId, ok: true, result: { panelId: 'board' } })
    } } }
    const agent = { ...scope(), caller: 'cate-agent' as const, grantedScopes: ['panel'] }
    const target = { isDestroyed: () => false, webContents: { id: 2, send: (_: string, payload: { requestId: string }) => {
      ipcListeners.get(CATE_HOST_FORWARD_REPLY)!({ sender: { id: 2 } }, { requestId: payload.requestId, ok: true, result: { ok: true, panelShown: true } })
    } } }
    windowsById.set(2, target)
    focusWindow.mockClear()
    const args = { kind: 'panel', id: 'target' }
    expect(await dispatchCateInvoke(agent, 'cate.show', args)).toMatchObject({ ok: true, deferred: true, panelShown: false })
    expect(await dispatchCateInvoke(agent, 'cate.show', args)).toMatchObject({ ok: true, deferred: true, panelShown: false })
    expect(focusWindow).not.toHaveBeenCalled()
    const { ipcMain } = await import('electron')
    const apply = vi.mocked(ipcMain.handle).mock.calls.findLast(([channel]) => channel === APPLY_PANEL_ACTION)![1]
    expect(await apply({ sender: { id: 1 } } as Electron.IpcMainInvokeEvent, offers[0], 'board')).toBe(false)
    expect(await apply({ sender: { id: 2 } } as Electron.IpcMainInvokeEvent, offers[1], 'board')).toBe(false)
    expect(await apply({ sender: { id: 1 } } as Electron.IpcMainInvokeEvent, offers[1], 'board')).toBe(true)
    expect(focusWindow).toHaveBeenCalledExactlyOnceWith(target)
  })

  it('show scrolls and highlights a browser reference only after the browser claim check', async () => {
    registerExtensionHandlers()
    windowPanelList.value = [{ panelId: 'browser-1', type: 'browser', workspaceId: WS, ownerWindowId: 2 }]
    const calls: Array<{ method: string; args: Record<string, unknown> }> = []
    const send = vi.fn((_channel: string, payload: { requestId: string; method: string; args: Record<string, unknown> }) => {
      calls.push(payload)
      ipcListeners.get('cate:hostActionReply')?.({}, { requestId: payload.requestId, ok: true,
        result: payload.method === 'cate.show' ? { ok: true, panelShown: true, targetShown: true } : undefined })
    })
    windowsById.set(2, { isDestroyed: () => false, webContents: { id: 2, send } })
    const agent = { ...scope(), caller: 'cate-agent' as const, actorId: 'human:test', grantedScopes: ['panel', 'browser'], checkPanelClaim: () => null }
    expect(await dispatchCateInvoke(agent, 'cate.show', { kind: 'browser', id: 'browser-1', itemId: '@s1e1' })).toMatchObject({ panelShown: true, targetShown: true })
    expect(calls.map(call => [call.method, call.args.command])).toEqual([
      ['cate.browser.command', ['scrollintoview', '@s1e1']], ['cate.browser.command', ['highlight', '@s1e1']], ['cate.show', undefined],
    ])
    calls.length = 0
    expect(await dispatchCateInvoke({ ...agent, checkPanelClaim: () => ({ ok: false as const, code: 'no-claim', message: 'No claim' }) }, 'cate.show', { kind: 'browser', id: 'browser-1', itemId: '@s1e1' })).toMatchObject({ ok: false, code: 'no-claim' })
    expect(calls).toEqual([])
  })

  it('denies methods whose scope the manifest does not declare', async () => {
    // No declared scopes → every scoped method is rejected, but version /
    // panel.* stay allowed (feature detection + panel self-control).
    state.scopes = undefined
    const forward = vi.fn()
    expect(await dispatchCateInvoke(scope(forward), 'cate.version', undefined)).toBe(9)
    expect(await dispatchCateInvoke(scope(forward), 'cate.storage.get', { key: 'k' })).toEqual({ error: 'scope-denied', method: 'cate.storage.get' })
    expect(await dispatchCateInvoke(scope(forward), 'cate.editor.openFile', { path: 'x' })).toEqual({ error: 'scope-denied', method: 'cate.editor.openFile' })
    expect(await dispatchCateInvoke(scope(forward), 'cate.theme.get', undefined)).toEqual({ error: 'scope-denied', method: 'cate.theme.get' })
    expect(forward).not.toHaveBeenCalled()
  })

  it('T-U-063: an extension\'s panel needs no scope for cate.data.* and cate.extension.open; the agent\'s other extension commands are refused without coding-agent', async () => {
    // A panel that declared nothing at all.
    state.scopes = undefined
    extensionDataCalls.length = 0
    const asPanel = { workspaceId: WS, caller: 'extension', extensionId: EXT, panelId: PANEL }
    for (const command of ['list', 'show', 'records', 'read', 'add', 'edit', 'remove', 'attach', 'attachmentUrl']) {
      expect(await dispatchCateInvoke(scope(), `cate.data.${command}`, { item: 'itm_7c2e19' }), command).toEqual({ reached: `data.${command}` })
    }
    expect(await dispatchCateInvoke(scope(), 'cate.extension.open', { item: 'itm_7c2e19' })).toEqual({ reached: 'extension.open' })
    // Every one of them arrived as that extension's panel, never as an agent or the app itself.
    expect(extensionDataCalls).toHaveLength(10)
    for (const call of extensionDataCalls) expect(call.host, call.command).toEqual(asPanel)
    expect(extensionDataCalls.at(-1)).toMatchObject({ kind: 'extension', command: 'open', args: { item: 'itm_7c2e19' } })

    // Managing extensions is the agent's: without the coding-agent scope the call never reaches the service.
    extensionDataCalls.length = 0
    for (const command of ['reload', 'add', 'list', 'describe', 'logs', 'screenshot', 'remove']) {
      expect(await dispatchCateInvoke(scope(), `cate.extension.${command}`, { extension: EXT }), command).toEqual({ error: 'scope-denied', method: `cate.extension.${command}` })
    }
    expect(extensionDataCalls).toEqual([])
    // Declaring an unrelated scope changes nothing; a method that isn't one is unsupported, not let through.
    state.scopes = ['storage', 'workspace.read']
    expect(await dispatchCateInvoke(scope(), 'cate.extension.reload', { extension: EXT })).toEqual({ error: 'scope-denied', method: 'cate.extension.reload' })
    expect(await dispatchCateInvoke(scope(), 'cate.data.list', {})).toEqual({ reached: 'data.list' })
  })

  it('authorizes the authenticated attachment only for the live item in its workspace', async () => {
    const panelId = 'cate-direct:attached'
    const actorSessionKey = `cate-agent:${WS}:${panelId}`
    actorStore.actorForSession.mockReturnValue({ id: actorSessionKey, displayName: 'Attached chat', kind: 'agent' })
    attachedChatForSession.mockReturnValue({ attachedToPanelId: 'source' })
    windowPanelList.value = [
      { workspaceId: 'different-workspace', panelId: 'source', type: 'extension', extensionItemId: 'itm_other', ownerWindowId: 1 },
      { workspaceId: WS, panelId: 'source', type: 'extension', extensionItemId: 'itm_attached', ownerWindowId: 2 },
    ]
    extensionDataCalls.length = 0
    const agent = { ...scope(), caller: 'cate-agent' as const, panelId, actorSessionKey, grantedScopes: [...CATE_AGENT_GRANTED_SCOPES] }
    await dispatchCateInvoke(agent, 'cate.data.apply', { item: 'itm_attached' })
    const host = extensionDataCalls[0]!.host
    const attached = host.attachedItem as (id: string) => boolean
    expect(host.actor).toMatchObject({ id: actorSessionKey })
    expect(attached('itm_attached')).toBe(true)
    expect(attached('itm_other')).toBe(false)
    expect(attachedChatForSession).toHaveBeenCalledWith(WS, panelId)
    attachedChatForSession.mockReturnValue(undefined)
    expect(attached('itm_attached')).toBe(false)
    await dispatchCateInvoke({ ...agent, actorSessionKey: 'different-session' }, 'cate.data.apply', { item: 'itm_attached' })
    expect(extensionDataCalls[1]?.host.attachedItem).toBeUndefined()
  })

  it('the agent\'s extension and data calls may act on the extension item the user attached to its message, and only that one', async () => {
    const session = 'voice-session'
    const agent = { ...scope(), caller: 'cate-agent' as const, actorSessionKey: session, grantedScopes: [...CATE_AGENT_GRANTED_SCOPES] }
    const capture: ContextEnvelope = {
      capturedAt: '2026-12-04T15:00:00Z',
      path: [{ kind: 'workspace', id: WS, label: 'Workspace' }, { kind: 'item', id: 'itm_selected', label: 'Note' }],
      rendering: { windowId: 1, panel: { id: 'notes-panel', type: 'extension' }, location: null },
    }
    const text = encodePromptedText('Edit this note', [capture])
    const delivery = new VoiceSelectionDelivery(WS, session)
    await delivery.send(text, [capture], async () => {})
    delivery.onEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }] } })
    const selectedItemOf = (call: { host: Record<string, unknown> }) => call.host.selectedItem as ((id: string) => boolean) | undefined
    extensionDataCalls.length = 0
    try {
      expect(await dispatchCateInvoke(agent, 'cate.extension.open', { item: 'itm_selected' })).toEqual({ reached: 'extension.open' })
      expect(await dispatchCateInvoke(agent, 'cate.data.edit', { item: 'itm_selected' })).toEqual({ reached: 'data.edit' })
      expect(extensionDataCalls).toHaveLength(2)
      for (const call of extensionDataCalls) {
        expect(selectedItemOf(call)?.('itm_selected'), call.command).toBe(true)
        expect(selectedItemOf(call)?.('itm_other'), call.command).toBe(false)
      }
      // Another session of the agent, and an extension's own panel, get no selection.
      extensionDataCalls.length = 0
      await dispatchCateInvoke({ ...agent, actorSessionKey: 'other-session' }, 'cate.extension.open', { item: 'itm_selected' })
      await dispatchCateInvoke(scope(), 'cate.extension.open', { item: 'itm_selected' })
      expect(extensionDataCalls.map(call => selectedItemOf(call)?.('itm_selected') ?? false)).toEqual([false, false])
    } finally {
      delivery.clear()
    }
    // Once the turn is over the selection no longer counts.
    extensionDataCalls.length = 0
    await dispatchCateInvoke(agent, 'cate.extension.open', { item: 'itm_selected' })
    expect(selectedItemOf(extensionDataCalls[0])?.('itm_selected') ?? false).toBe(false)
  })

  it('accepts a bare namespace scope for a more specific method (editor grants editor.write)', async () => {
    state.scopes = ['editor']
    const forward = vi.fn(async () => ({ panelId: 'new' }))
    expect(await dispatchCateInvoke(scope(forward), 'cate.editor.openFile', { path: 'x' })).toEqual({ panelId: 'new' })
  })

  it('gates every method behind the enabled check', async () => {
    state.enabled = false
    const forward = vi.fn()
    expect(await dispatchCateInvoke(scope(forward), 'cate.version', undefined)).toEqual({ error: 'not-enabled', method: 'cate.version' })
    expect(await dispatchCateInvoke(scope(forward), 'cate.storage.get', { key: 'k' })).toEqual({ error: 'not-enabled', method: 'cate.storage.get' })
    expect(await dispatchCateInvoke(scope(forward), 'cate.editor.openFile', { path: 'x' })).toEqual({ error: 'not-enabled', method: 'cate.editor.openFile' })
    // The security gate fires before any forward to a renderer.
    expect(forward).not.toHaveBeenCalled()
  })
})

describe('dispatchCateInvoke — Phase 2.1 actor boundary', () => {
  const actor = {
    id: 'agent:codex:session-1',
    displayName: 'Codex',
    kind: 'agent',
    createdAt: '2026-08-26T12:00:00.000Z',
  }

  const terminalScope = (): InvokeScope => ({
    extensionId: 'terminal',
    workspaceId: WS,
    panelId: PANEL,
    caller: 'terminal',
    actorId: actor.id,
    actorSessionKey: 'session-1',
    grantedScopes: ['coding-agent'],
    forward: vi.fn(),
  })

  it('T-U-5.2.03 actor status carries parentActorId and live worker count', async () => {
    actorStore.actorForSession.mockReturnValue(actor)
    actorStore.getActor.mockReturnValue({ ...actor, parentActorId: 'parent' })
    actorStore.listActors.mockReturnValue([{ ...actor, parentActorId: 'parent' }, { ...actor, id: 'child', parentActorId: actor.id }, { ...actor, id: 'ended-child', parentActorId: actor.id, endedAt: 'now' }])
    actorOperations.status.mockReturnValue({ displayName: actor.displayName, activity: 'active' })
    const { teamStore } = await import('../agents/teamStore')
    const children = vi.spyOn(teamStore, 'childrenOf').mockReturnValue([{ ...actor, id: 'child' } as Actor, { ...actor, id: 'ended-child', endedAt: 'now' } as Actor])
    try { expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.status', { actorId: actor.id })).toMatchObject({ parentActorId: 'parent', workers: 1, activity: 'active' }) }
    finally { children.mockRestore() }
  })

  it('T-U-5.2.49 live tree retains observable ended ancestors but excludes ended leaves', async () => {
    const parent = { ...actor, id: 'ended-parent', endedAt: 'yesterday' }
    const child = { ...actor, parentActorId: parent.id }
    actorStore.actorForSession.mockReturnValue(child)
    actorOperations.listActors.mockReturnValue([child])
    actorStore.getActor.mockImplementation((id: string) => id === parent.id ? parent : undefined)
    const observe = vi.spyOn(actorCapabilityStore, 'hasCapability').mockReturnValue(true)
    try {
      expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.list', { tree: true })).toEqual([
        { ...parent, treeDepth: 0 }, { ...child, treeDepth: 1 },
      ])
      observe.mockReturnValue(false)
      actorOperations.listActors.mockReturnValue([child])
      expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.list', { tree: true })).toEqual([{ ...child, treeDepth: 0 }])
    } finally { observe.mockRestore() }
  })

  it('T-U-5.2.49 lists live tree by default and includes ended visible workers with --all', async () => {
    const worker = { ...actor, id: 'worker', parentActorId: actor.id, endedAt: 'then', outcome: 'incomplete' }
    const hidden = { ...worker, id: 'hidden' }
    actorStore.actorForSession.mockReturnValue(actor)
    actorStore.listActiveActors.mockReturnValue([actor])
    actorStore.listActors.mockReturnValue([actor, worker, hidden])
    const permission = vi.spyOn(actorCapabilityStore, 'hasCapability').mockImplementation((_caller, _capability, target) => target === worker.id)
    try {
      expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.list', { tree: true })).toEqual([{ ...actor, isSelf: true, treeDepth: 0 }])
      expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.list', { tree: true, all: true })).toEqual([{ ...actor, isSelf: true, treeDepth: 0 }, { ...worker, treeDepth: 1 }])
    } finally { permission.mockRestore() }
  })

  it('T-U-2.1.19 dispatches whoami and ambient list from the resolved actor binding', async () => {
    actorStore.whoami.mockReturnValue({ ...actor, capabilities: [] })
    actorStore.listActiveActors.mockReturnValue([actor])
    for (const caller of ['first-party', 'terminal', 'cate-agent'] as const) {
      const callerScope = { ...terminalScope(), caller }
      expect(authorizeCateInvoke(callerScope, 'cate.actor.whoami', {})).toBeNull()
      expect(await dispatchCateInvoke(callerScope, 'cate.actor.whoami', {}))
        .toEqual({ ...actor, capabilities: [] })
    }
    expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.list', {}))
      .toEqual([{ ...actor, isSelf: true }])
    expect(actorStore.whoami).toHaveBeenCalledWith('session-1')
  })

  it('AUX-2.1.19 keeps every actor id and marks only the caller row in list wire payloads', async () => {
    const human = {
      id: 'human:secret',
      displayName: 'Matt',
      kind: 'human',
      createdAt: '2026-08-26T12:00:00.000Z',
    }
    actorStore.listActiveActors.mockReturnValue([human, actor])

    for (const caller of ['terminal', 'cate-agent'] as const) {
      expect(await dispatchCateInvoke(
        { ...terminalScope(), caller },
        'cate.actor.list',
        {},
      )).toEqual([
        human,
        { ...actor, isSelf: true },
      ])
    }

    actorStore.actorForSession.mockReturnValue(human)
    expect(await dispatchCateInvoke(
      { ...terminalScope(), caller: 'first-party', actorId: undefined },
      'cate.actor.list',
      {},
    )).toEqual([
      { ...human, isSelf: true },
      actor,
    ])

    actorStore.actorForSession.mockReturnValue(undefined)
    expect(await dispatchCateInvoke(
      { ...terminalScope(), actorId: undefined },
      'cate.actor.list',
      {},
    )).toEqual([human, actor])
  })

  it('AUX-2.1.07 dispatches self rename by session and human override by resolved id only', async () => {
    actorStore.renameSelf.mockReturnValue({ ...actor, displayName: 'Researcher' })
    actorStore.renameAsHuman.mockReturnValue({ ...actor, displayName: 'Scout' })
    expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.name', { displayName: 'Researcher' }))
      .toMatchObject({ displayName: 'Researcher' })
    const humanScope = { ...terminalScope(), caller: 'first-party' as const, actorSessionKey: 'human-process' }
    expect(await dispatchCateInvoke(humanScope, 'cate.actor.rename', {
      actorId: actor.id,
      displayName: 'Scout',
    })).toMatchObject({ displayName: 'Scout' })
    expect(actorStore.renameAsHuman).toHaveBeenCalledWith('human-process', actor.id, 'Scout')
  })

  it('AUX-2.1.08 requires the human actor to use Settings for its own rename', async () => {
    actorStore.actorForSession.mockReturnValue({ kind: 'human' })
    expect(await dispatchCateInvoke(
      { ...terminalScope(), caller: 'first-party', actorSessionKey: 'human-process' },
      'cate.actor.name',
      { displayName: 'Matthew' },
    )).toEqual({
      ok: false,
      code: 'human-settings-only',
      message: `Rename the human actor in ${BRAND.name} Global Settings → General`,
    })
    expect(actorStore.renameSelf).not.toHaveBeenCalled()
  })

  it('AUX-2.1.09 returns structured actor-store errors and rejects extension callers', async () => {
    actorStore.renameSelf.mockImplementation(() => { throw Object.assign(new Error('taken'), { code: 'name-taken' }) })
    expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.name', { displayName: 'Matt' })).toEqual({
      ok: false,
      code: 'name-taken',
      message: 'taken',
    })
    expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.name', {})).toEqual({
      ok: false,
      code: 'bad-args',
      message: 'Missing display name',
    })
    actorStore.renameSelf.mockImplementation(() => { throw new Error('unexpected failure') })
    expect(await dispatchCateInvoke(terminalScope(), 'cate.actor.name', { displayName: 'Matt' })).toEqual({
      ok: false,
      code: 'actor-operation-failed',
      message: 'unexpected failure',
    })
    expect(await dispatchCateInvoke(scope(), 'cate.actor.list', {})).toEqual({
      error: 'first-party-only',
      method: 'cate.actor.list',
    })
  })
})

describe('dispatchCateInvoke — Cate Agent orchestration boundary', () => {
  beforeEach(() => {
    const caller = {
      id: 'agent:caller', displayName: 'Caller', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    actorStore.getActor.mockReturnValue(caller)
    actorStore.actorForSession.mockReturnValue(caller)
    actorOperations.requireSpawn.mockReset()
    actorOperations.requireTerminate.mockReset()
  })

  it('T-U-2.3.11 / AUX-2.3.18 gates worker spawn before admission', async () => {
    codingAgents.answer.mockImplementation(createDrawnByWindow)
    const invokeScope = {
      ...scope(),
      caller: 'terminal' as const,
      actorId: 'agent:caller',
      actorSessionKey: 'caller-session',
      grantedScopes: ['coding-agent'],
    }
    const forward = vi.fn(async () => ({ id: 'worker-1' }))
    const result = await dispatchCateInvoke(
      { ...invokeScope, forward },
      'cate.codingAgent.create',
      { prompt: 'Work' },
    )
    expect(actorOperations.requireSpawn).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent:caller' }))
    expect(result).toEqual({ id: 'worker-1' })
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.objectContaining({ creatorActorId: 'agent:caller' }),
    }))

    actorOperations.requireSpawn.mockImplementation(() => {
      throw Object.assign(new Error("Actor Caller does not hold 'spawn'"), {
        code: 'capability-missing',
      })
    })
    codingAgents.answer.mockClear()
    const deniedForward = vi.fn(async () => ({ id: 'should-not-run' }))
    expect(await dispatchCateInvoke(
      { ...invokeScope, forward: deniedForward },
      'cate.codingAgent.create',
      { prompt: 'Denied' },
    )).toEqual({
      ok: false,
      code: 'capability-missing',
      message: "Actor Caller does not hold 'spawn'",
    })
    expect(deniedForward).not.toHaveBeenCalled()
    expect(codingAgents.answer).not.toHaveBeenCalled()
  })
  it('AUX-2.3.20 checks a terminal caller against the worker before stopping it', async () => {
    const caller = {
      id: 'agent:caller', displayName: 'Caller', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    const worker = {
      id: `cate-agent:${WS}:worker-panel`, displayName: 'Worker', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    actorStore.actorForSession.mockImplementation((sessionKey: string) => (
      sessionKey === 'caller-session' ? caller : sessionKey === worker.id ? worker : undefined
    ))
    actorOperations.requireTerminate.mockImplementation(() => {
      throw Object.assign(new Error("Actor Caller does not hold 'terminate' on Worker"), {
        code: 'capability-missing',
      })
    })
    codingAgents.panelOfRun.mockImplementation((_ws, owner, runId) => owner === PANEL && runId === 'worker-1' ? 'worker-panel' : undefined)
    codingAgents.answer.mockClear()
    const fallback = vi.fn(async () => ({ ok: true }))

    const result = await dispatchCateInvoke({
      ...scope(fallback),
      caller: 'terminal',
      actorId: caller.id,
      actorSessionKey: 'caller-session',
      grantedScopes: ['coding-agent'],
    }, 'cate.codingAgent.stop', { runId: 'worker-1' })

    expect(result).toEqual({
      ok: false,
      code: 'capability-missing',
      message: "Actor Caller does not hold 'terminate' on Worker",
    })
    expect(actorOperations.requireTerminate).toHaveBeenCalledWith(caller, worker)
    expect(caller.id).not.toBe(worker.id)
    expect(codingAgents.answer).not.toHaveBeenCalled()
    expect(fallback).not.toHaveBeenCalled()
  })
  it('AUX-2.3.25 checks pi against its worker rather than against itself', async () => {
    const pi = {
      id: `cate-agent:${WS}:${PANEL}`, displayName: 'Supervisor', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    const worker = {
      id: `cate-agent:${WS}:worker-panel`, displayName: 'Worker', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    actorStore.actorForSession.mockImplementation((sessionKey: string) => (
      sessionKey === 'pi-session' ? pi : sessionKey === worker.id ? worker : undefined
    ))
    actorOperations.requireTerminate.mockImplementation(() => {
      throw Object.assign(new Error("Actor Supervisor does not hold 'terminate' on Worker"), {
        code: 'capability-missing',
      })
    })
    codingAgents.panelOfRun.mockImplementation(() => 'worker-panel')
    codingAgents.answer.mockClear()

    const result = await dispatchCateInvoke({
      ...scope(), caller: 'cate-agent', actorId: pi.id, actorSessionKey: 'pi-session',
      grantedScopes: ['coding-agent'],
    }, 'cate.codingAgent.stop', { runId: 'worker-1' })

    expect(result).toMatchObject({ ok: false, code: 'capability-missing' })
    expect(actorOperations.requireTerminate).toHaveBeenCalledWith(pi, worker)
    expect(pi.id).not.toBe(worker.id)
    expect(codingAgents.answer).not.toHaveBeenCalled()
  })
  it('AUX-2.3.26 stops the worker when the caller may terminate it, with or without a window', async () => {
    const caller = {
      id: 'agent:caller', displayName: 'Caller', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    const worker = {
      id: `cate-agent:${WS}:worker-panel`, displayName: 'Worker', kind: 'agent', createdAt: '2026-08-28T12:00:00.000Z',
    }
    actorStore.actorForSession.mockImplementation((sessionKey: string) => (
      sessionKey === 'caller-session' ? caller : sessionKey === worker.id ? worker : undefined
    ))
    codingAgents.panelOfRun.mockImplementation(() => 'worker-panel')
    codingAgents.answer.mockImplementation(async () => ({ ok: true, result: { id: 'worker-1', status: 'stopped' } }))
    const fallback = vi.fn()

    const result = await dispatchCateInvoke({
      ...scope(fallback), caller: 'terminal', actorId: caller.id, actorSessionKey: 'caller-session',
      grantedScopes: ['coding-agent'],
    }, 'cate.codingAgent.stop', { runId: 'worker-1' })

    expect(result).toEqual({ id: 'worker-1', status: 'stopped' })
    expect(actorOperations.requireTerminate).toHaveBeenCalledWith(caller, worker)
    expect(codingAgents.answer).toHaveBeenCalledWith(WS, PANEL, 'stop', expect.objectContaining({ runId: 'worker-1' }), expect.anything())
    expect(fallback).not.toHaveBeenCalled()
  })
  it('AUX-2.3.27 returns the Phase 1 run error when stop cannot resolve the run', async () => {
    codingAgents.panelOfRun.mockImplementation(() => undefined)
    codingAgents.answer.mockClear()
    const forward = vi.fn()
    const result = await dispatchCateInvoke({
      ...scope(forward), caller: 'terminal', actorSessionKey: 'caller-session',
      grantedScopes: ['coding-agent'],
    }, 'cate.codingAgent.stop', { runId: 'missing-run' })

    expect(result).toEqual({ error: 'coding-agent-not-found', method: 'cate.codingAgent.stop' })
    expect(actorOperations.requireTerminate).not.toHaveBeenCalled()
    expect(forward).not.toHaveBeenCalled()
    expect(codingAgents.answer).not.toHaveBeenCalled()
  })
  it('stops a deleted mission\'s workers through main\'s record, with no window needed', async () => {
    codingAgents.answer.mockImplementation(async () => ({ ok: true, result: { stopped: 2 } }))
    await stopCodingAgentsForMission(WS, 'supervisor-1')
    expect(codingAgents.answer).toHaveBeenCalledWith(WS, 'supervisor-1', 'stopAll', {})
  })
  it('allows a long monitor call without extending unrelated host actions', () => {
    expect(forwardTimeoutMs('cate.codingAgent.wait')).toBe(65_000)
    expect(forwardTimeoutMs('cate.codingAgent.apply')).toBe(10_000)
    expect(forwardTimeoutMs('cate.codingAgent.discard')).toBe(10_000)
    expect(forwardTimeoutMs('cate.editor.openFile')).toBe(10_000)
  })

  it('maps every native coding-agent method to its dedicated scope', () => {
    for (const verb of [
      'list', 'create', 'send', 'wait', 'inspect', 'review', 'apply', 'keep', 'discard', 'stop',
    ]) {
      expect(requiredScopeFor(`cate.codingAgent.${verb}`)).toBe('coding-agent')
    }
  })

  it('gives main the embedded Cate Agent\'s calls with its cwd; a window open draws a new run', async () => {
    codingAgents.answer.mockImplementation(createDrawnByWindow)
    const forward = vi.fn(async () => ({ id: 'run-1' }))
    const result = await dispatchCateInvoke({
      extensionId: 'cate-agent',
      workspaceId: WS,
      panelId: 'cate-direct:chat-1',
      caller: 'cate-agent',
      actorId: 'agent:caller',
      actorSessionKey: 'cate-agent-session',
      originCwd: '/ws/worktrees/feature',
      grantedScopes: [...CATE_AGENT_GRANTED_SCOPES],
      forward,
    }, 'cate.codingAgent.create', { agentId: 'codex', prompt: 'Implement it' })

    expect(result).toEqual({ id: 'run-1' })
    const routed = { agentId: 'codex', prompt: 'Implement it', _cateOriginCwd: '/ws/worktrees/feature', creatorActorId: 'agent:caller' }
    expect(codingAgents.answer).toHaveBeenCalledWith(WS, 'cate-direct:chat-1', 'create', routed, expect.objectContaining({ actorId: 'agent:caller' }))
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({
      method: 'cate.codingAgent.create',
      panelId: 'cate-direct:chat-1',
      args: routed,
    }))
  })
  it('phase17 T-I-048 Pi with the switch and every cell off still reaches each permission area', () => {
    const pi = {
      extensionId: 'cate-agent', workspaceId: WS, panelId: 'pi-panel', forward: vi.fn(),
      grantedScopes: [...CATE_AGENT_GRANTED_SCOPES], caller: 'cate-agent' as const,
    }
    const cells = CLI_PERMISSIONS.flatMap(surface =>
      CLI_ACCESS_LEVELS.flatMap(access => cliPermissionCellFor(surface, access) ?? []))
    const methods = [
      ...CLI_PERMISSIONS.flatMap(surface => surface.readMethods),
      ...CLI_PERMISSIONS.flatMap(surface => surface.navigateMethods ?? []),
      'cate.browser.click', 'cate.terminal.press', 'cate.panel.close', 'cate.editor.openFile',
      'cate.ui.notify', 'cate.codingAgent.create', 'cate.search.web', 'cate.tools.call',
    ].filter(method => method !== 'cate.browser.readCommand')
    const areas = new Set(methods.map(method => cliPermissionForMethod(method)?.key))
    // Every cell a request can reach is covered (Editor → Read has no request of its own).
    expect(cells.map(cell => cell.key).filter(key => !areas.has(key))).toEqual(['cliEditorReadEnabled'])
    const stored = settings as Record<string, unknown>
    const saved = { ...stored }
    try {
      settings.cliEnabled = false
      for (const cell of cells) stored[cell.key] = false
      for (const method of methods) expect(authorizeCateInvoke(pi, method, {}), method).toBeNull()
    } finally {
      for (const key of Object.keys(stored)) if (!(key in saved)) delete stored[key]
      Object.assign(stored, saved)
    }
  })

  it('phase17 T-I-049 terminal caller: switch off refuses all; one cell off refuses its area only', () => {
    const terminal = {
      extensionId: 'cate-agent', workspaceId: WS, panelId: 'terminal-1', forward: vi.fn(),
      grantedScopes: [...CATE_AGENT_GRANTED_SCOPES], caller: 'terminal' as const,
    }
    const cells = CLI_PERMISSIONS.flatMap(surface =>
      CLI_ACCESS_LEVELS.flatMap(access => cliPermissionCellFor(surface, access) ?? []))
    // One real request per area: the listed read/navigate methods plus a control verb per row.
    const candidates = [
      ...CLI_PERMISSIONS.flatMap(surface => surface.readMethods),
      ...CLI_PERMISSIONS.flatMap(surface => surface.navigateMethods ?? []),
      'cate.browser.click', 'cate.terminal.press', 'cate.panel.close', 'cate.editor.openFile',
      'cate.ui.notify', 'cate.codingAgent.create', 'cate.search.web', 'cate.tools.call',
    ].filter(method => method !== 'cate.browser.readCommand')
    const requests = cells.flatMap(cell => {
      const method = candidates.find(m => cliPermissionForMethod(m)?.key === cell.key)
      return method ? [{ cell, method }] : []
    })
    // Editor → Read has no request of its own yet, so no request can reach it.
    expect(cells.filter(cell => !requests.some(r => r.cell === cell)).map(cell => cell.key))
      .toEqual(['cliEditorReadEnabled'])
    const refusal = (method: string) => {
      type Refusal = { error?: string; message?: string } | null
      const result = authorizeCateInvoke(terminal, method, {}) as Refusal
      return result?.error ?? result?.message ?? null
    }
    const stored = settings as Record<string, unknown>
    const saved = { ...stored }
    const allOn = () => { for (const cell of cells) stored[cell.key] = true }
    try {
      allOn()
      for (const { method } of requests) expect(refusal(method), method).toBeNull()

      settings.cliEnabled = false
      const off = [
        cliText('app.disabledError'),
        cliText('app.disabled'),
      ]
      for (const { method } of requests) expect(off, method).toContain(refusal(method))
      settings.cliEnabled = true

      for (const { cell } of requests) {
        allOn()
        stored[cell.key] = false
        const denial = cliPermissionDenied(cell)
        for (const request of requests) {
          const expected = request.cell.key === cell.key ? denial : null
          expect(refusal(request.method), `${cell.key} off: ${request.method}`).toBe(expected)
        }
      }
    } finally {
      for (const key of Object.keys(stored)) if (!(key in saved)) delete stored[key]
      Object.assign(stored, saved)
    }
  })

  it('allows first-party terminals and denies extensions even with the scope', async () => {
    codingAgents.answer.mockImplementation(createDrawnByWindow)
    const forward = vi.fn()
    expect(await dispatchCateInvoke({
      extensionId: 'terminal',
      workspaceId: WS,
      panelId: 'terminal-supervisor',
      caller: 'first-party',
      actorId: 'agent:caller',
      actorSessionKey: 'terminal-session',
      grantedScopes: ['coding-agent'],
      forward: vi.fn(async () => ({ id: 'run-terminal' })),
    }, 'cate.codingAgent.create', { agentId: 'codex', prompt: 'Do it' }))
      .toEqual({ id: 'run-terminal' })

    codingAgents.answer.mockClear()
    expect(await dispatchCateInvoke({
      extensionId: EXT,
      workspaceId: WS,
      panelId: undefined,
      caller: 'extension',
      grantedScopes: ['coding-agent'],
      forward,
    }, 'cate.codingAgent.create', { agentId: 'codex', prompt: 'No' })).toEqual({
      error: 'first-party-only',
      method: 'cate.codingAgent.create',
    })
    expect(forward).not.toHaveBeenCalled()
    expect(codingAgents.answer).not.toHaveBeenCalled()
  })
  it('T-U-23.2.08 every other coding-agent method is answered by main\'s record and never sent to a window', async () => {
    const forward = vi.fn()
    for (const verb of ['list', 'send', 'wait', 'inspect', 'review', 'apply', 'keep', 'discard']) {
      codingAgents.answer.mockImplementationOnce(async (_ws, _owner, name) => ({ ok: true, result: { answered: name } }))
      expect(await dispatchCateInvoke({
        extensionId: 'cate-agent', workspaceId: WS, panelId: 'supervisor-1', caller: 'cate-agent',
        grantedScopes: [...CATE_AGENT_GRANTED_SCOPES], forward,
      }, `cate.codingAgent.${verb}`, { runId: 'run-1' })).toEqual({ answered: verb })
    }
    expect(forward).not.toHaveBeenCalled()
    // A refusal keeps the shape callers read.
    codingAgents.answer.mockImplementationOnce(async () => ({ ok: false, error: 'coding-agent-not-found' }))
    expect(await dispatchCateInvoke({
      extensionId: 'cate-agent', workspaceId: WS, panelId: 'supervisor-1', caller: 'cate-agent',
      grantedScopes: [...CATE_AGENT_GRANTED_SCOPES], forward,
    }, 'cate.codingAgent.inspect', { runId: 'nope' })).toEqual({ error: 'coding-agent-not-found', method: 'cate.codingAgent.inspect' })
  })
})

describe('dispatchCateInvoke — cate.agent.* (open/send/dispose; run is gone)', () => {
  const fakeWin = { isDestroyed: () => false, webContents: {} }
  // Consent is granted once per extension for the app session, so each test
  // uses a fresh extension id to stay isolated.
  let seq = 0
  const agentScope = (): InvokeScope => ({
    extensionId: `cate.agent-test-${++seq}`,
    workspaceId: WS,
    panelId: PANEL,
    forward: vi.fn(),
  })

  it('cate.agent.run is no longer a method (compose open -> send -> dispose)', async () => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.run', { prompt: 'hi' }))
      .toEqual({ error: 'unsupported', method: 'cate.agent.run' })
  })

  it('denies cate.agent.open when the manifest lacks the agent scope', async () => {
    // default scopes (no `agent`)
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.open', {}))
      .toEqual({ error: 'scope-denied', method: 'cate.agent.open' })
    expect(openForExtension).not.toHaveBeenCalled()
  })

  it('opens a session after consent and sends one turn', async () => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    const s = agentScope()
    const opened = await dispatchCateInvoke(s, 'cate.agent.open', {})
    expect(opened).toEqual({ sessionId: 'sess-1' })
    expect(showMessageBox).toHaveBeenCalledTimes(1) // first-use consent
    expect(openForExtension).toHaveBeenCalledWith({
      workspaceId: WS,
      locator: '/ws/root',
      extensionId: s.extensionId,
      sender: fakeWin.webContents,
      resume: undefined,
    })
    const res = await dispatchCateInvoke(s, 'cate.agent.send', { sessionId: 'sess-1', prompt: 'build it' })
    expect(res).toEqual({ text: 'reply', message: { role: 'assistant' } })
    expect(sendForExtension).toHaveBeenCalledWith({ extensionId: s.extensionId, sessionId: 'sess-1', text: 'build it' })
  })

  it('rejects a send without a prompt or session before touching the agent', async () => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.send', { sessionId: 'sess-1', prompt: '   ' }))
      .toEqual({ error: 'bad-args', method: 'cate.agent.send' })
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.send', { prompt: 'hi' }))
      .toEqual({ error: 'bad-args', method: 'cate.agent.send' })
    expect(sendForExtension).not.toHaveBeenCalled()
  })

  it('does not open when the user denies consent', async () => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    showMessageBox.mockResolvedValue({ response: 1 }) // Deny
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.open', {}))
      .toEqual({ error: 'consent-denied', method: 'cate.agent.open' })
    expect(openForExtension).not.toHaveBeenCalled()
  })

  it('surfaces the one-turn-at-a-time guard as agent-busy', async () => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    sendForExtension.mockRejectedValueOnce(new Error('agent-busy'))
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.send', { sessionId: 'sess-1', prompt: 'hi' }))
      .toEqual({ error: 'agent-busy', method: 'cate.agent.send' })
  })

  it('cancels this extension\'s in-flight run', async () => {
    state.scopes = ['agent']
    const s = agentScope()
    expect(await dispatchCateInvoke(s, 'cate.agent.cancel', undefined)).toEqual({ ok: true })
    expect(cancelForExtension).toHaveBeenCalledWith(s.extensionId)
  })

  it('opens a session after consent and returns its handle', async () => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    const s = agentScope()
    // A valid resume handle is a session-jsonl path inside this workspace's
    // .cooperate/agent dir (getWorkspaceInfo → rootPath '/ws/root').
    const validResume = `/ws/root/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/-ws-root--/abc.jsonl`
    const res = await dispatchCateInvoke(s, 'cate.agent.open', { resume: validResume })
    expect(res).toEqual({ sessionId: 'sess-1' })
    expect(showMessageBox).toHaveBeenCalledTimes(1) // first-use consent
    expect(openForExtension).toHaveBeenCalledWith({
      workspaceId: WS,
      locator: '/ws/root',
      extensionId: s.extensionId,
      sender: fakeWin.webContents,
      // boundedResumePath canonicalizes via the local host's path flavor, so on
      // Windows the accepted handle comes back with native separators.
      resume: path.normalize(validResume),
    })
  })

  it('opens a fresh session when no resume is supplied', async () => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    const s = agentScope()
    const res = await dispatchCateInvoke(s, 'cate.agent.open', {})
    expect(res).toEqual({ sessionId: 'sess-1' })
    expect(openForExtension).toHaveBeenCalledWith(
      expect.objectContaining({ extensionId: s.extensionId, resume: undefined }),
    )
  })

  it.each([
    ['a parent-traversal resume', `/ws/root/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/../../../etc/passwd`],
    ['an absolute resume outside the workspace', '/etc/x'],
    ['another workspace\'s session', `/other/project/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/s/x.jsonl`],
    ['a relative resume (not an absolute session path)', '../../other/session.jsonl'],
    ['a bare basename (codingManager needs a full path)', 'abc.jsonl'],
  ])('rejects %s before reaching codingManager', async (_label, resume) => {
    state.scopes = ['agent']
    activeWindow.value = fakeWin
    const res = await dispatchCateInvoke(agentScope(), 'cate.agent.open', { resume })
    expect(res).toEqual({ error: 'invalid-resume', method: 'cate.agent.open' })
    expect(openForExtension).not.toHaveBeenCalled()
    // Rejected before the consent prompt, too.
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('sends a turn to an open session without re-prompting consent', async () => {
    state.scopes = ['agent']
    const s = agentScope()
    const res = await dispatchCateInvoke(s, 'cate.agent.send', { sessionId: 'sess-1', prompt: '  hi  ' })
    expect(res).toEqual({ text: 'reply', message: { role: 'assistant' } })
    expect(sendForExtension).toHaveBeenCalledWith({ extensionId: s.extensionId, sessionId: 'sess-1', text: 'hi' })
    expect(showMessageBox).not.toHaveBeenCalled() // no consent gate on send
  })

  it('rejects a send with no sessionId or prompt', async () => {
    state.scopes = ['agent']
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.send', { prompt: 'hi' }))
      .toEqual({ error: 'bad-args', method: 'cate.agent.send' })
    expect(sendForExtension).not.toHaveBeenCalled()
  })

  it('maps an unknown/foreign session to no-session', async () => {
    state.scopes = ['agent']
    sendForExtension.mockRejectedValueOnce(new Error('no-session'))
    expect(await dispatchCateInvoke(agentScope(), 'cate.agent.send', { sessionId: 'x', prompt: 'hi' }))
      .toEqual({ error: 'no-session', method: 'cate.agent.send' })
  })

  it('disposes an open session', async () => {
    state.scopes = ['agent']
    const s = agentScope()
    expect(await dispatchCateInvoke(s, 'cate.agent.dispose', { sessionId: 'sess-1' })).toEqual({ ok: true })
    expect(disposeForExtension).toHaveBeenCalledWith({ extensionId: s.extensionId, sessionId: 'sess-1' })
  })
})

describe('dispatchCateInvoke — cate.browser.* namespace', () => {
  // webContents.send throws so the real forwardToOwner resolves fast ('no-owner')
  // rather than waiting 10s for a reply, while still recording the target.
  function makeWin() {
    const send = vi.fn((..._args: unknown[]) => { throw new Error('no-reply') })
    return { win: { isDestroyed: () => false, webContents: { send } }, send }
  }

  function registerPanel(win: ReturnType<typeof makeWin>['win'], type: 'browser' | 'terminal' = 'browser') {
    windowPanelList.value = [{ panelId: `${type}-target`, type, ownerWindowId: 42 }]
    windowsById.set(42, win)
    return `${type}-target`
  }

  // Browser consent is granted once per extension for the app session (module-
  // level Set), so each consent test uses a fresh extension id to stay isolated.
  let extSeq = 0
  const extBrowserScope = (): InvokeScope => ({
    extensionId: `cate.browser-ext-${++extSeq}`,
    workspaceId: WS,
    panelId: PANEL,
    forward: vi.fn(),
  })

  it('maps every cate.browser.* method to the single `browser` scope', () => {
    expect(requiredScopeFor('cate.browser.open')).toBe('browser')
    expect(requiredScopeFor('cate.browser.back')).toBe('browser')
    expect(requiredScopeFor('cate.browser.wait')).toBe('browser')
    expect(requiredScopeFor('cate.browser.press')).toBe('browser')
  })

  it('panel.list/focus/close need the `panel` scope; panel self-identity stays scope-free', () => {
    expect(requiredScopeFor('cate.panel.list')).toBe('panel')
    expect(requiredScopeFor('cate.panel.focus')).toBe('panel')
    expect(requiredScopeFor('cate.panel.close')).toBe('panel')
    expect(requiredScopeFor('cate.panel.setTitle')).toBeNull()
  })

  it('denies panel.list without the panel scope', async () => {
    state.scopes = ['editor']
    const forward = vi.fn()
    expect(await dispatchCateInvoke(scope(forward), 'cate.panel.list', {})).toEqual({
      error: 'scope-denied',
      method: 'cate.panel.list',
    })
    expect(forward).not.toHaveBeenCalled()
  })

  it('lets a first-party caller with granted `browser` scope through the gate', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerPanel(win)
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    const res = await dispatchCateInvoke(s, 'cate.browser.back', { panelId })
    // Passed the scope gate and reached the forward to the active window (no
    // panelId given) — not scope-denied, no consent prompt for first-party.
    expect(res).not.toEqual({ error: 'scope-denied', method: 'cate.browser.back' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('denies an extension whose manifest lacks the `browser` scope', async () => {
    activeWindow.value = makeWin().win
    state.scopes = ['storage', 'editor'] // no browser
    const res = await dispatchCateInvoke(scope(), 'cate.browser.back', {})
    expect(res).toEqual({ error: 'scope-denied', method: 'cate.browser.back' })
  })

  it('routes an explicit browser panelId to that panel’s owner window', async () => {
    // A send spy that throws lets the real forwardToOwner resolve immediately
    // (it maps a failed send to 'no-owner') instead of waiting on a reply, while
    // still capturing exactly which window's webContents the method reached.
    const send = vi.fn((..._args: unknown[]) => { throw new Error('no-reply') })
    const ownerWin = { isDestroyed: () => false, webContents: { id: 7, send } }
    windowPanelList.value = [{ panelId: 'browser-7', type: 'browser', ownerWindowId: 42 }]
    windowsById.set(42, ownerWin)
    // Active window is a DIFFERENT window — the panelId must win over it.
    activeWindow.value = makeWin().win
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    await dispatchCateInvoke(s, 'cate.browser.back', { panelId: 'browser-7' })
    // Forwarded to the OWNER window (id 42's webContents), not the active window.
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![1]).toEqual(
      expect.objectContaining({ method: 'cate.browser.back', args: { panelId: 'browser-7' }, panelId: '' }),
    )
  })

  it('T-U-3.2.16 passes the resolved actor through a cate.browser forward', async () => {
    const { win, send } = makeWin()
    const panelId = registerPanel(win)
    const actor = {
      id: 'agent:a', displayName: 'Agent A', kind: 'agent' as const, color: '#d05c5c',
      createdAt: '2026-09-07T00:00:00.000Z', endedAt: '2026-09-07T01:00:00.000Z',
      sessionKey: 'secret-session', credential: 'secret-token',
    }
    actorStore.actorForSession.mockReturnValue(actor)
    await dispatchCateInvoke({
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'terminal', actorId: actor.id, actorSessionKey: 'session-a',
      grantedScopes: ['browser'], checkPanelClaim: () => null,
    }, 'cate.browser.click', { panelId, ref: '@s1e1' })
    const forwarded = send.mock.calls[0]![1] as { actor: Record<string, unknown> }
    expect(forwarded.actor).toEqual({
      id: actor.id, displayName: actor.displayName, kind: actor.kind, color: actor.color,
    })
    expect(Object.keys(forwarded.actor).sort()).toEqual(['color', 'displayName', 'id', 'kind'])
  })

  it('T-U-3.2.17 passes the resolved actor through a cate.terminal forward', async () => {
    const { win, send } = makeWin()
    const panelId = registerPanel(win, 'terminal')
    const actor = { id: 'agent:a', displayName: 'Agent A', kind: 'agent' as const, color: '#d05c5c' }
    actorStore.actorForSession.mockReturnValue(actor)
    await dispatchCateInvoke({
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'terminal', actorId: actor.id, actorSessionKey: 'session-a',
      grantedScopes: ['terminal'], checkPanelClaim: () => null,
    }, 'cate.terminal.read', { panelId })
    expect(send.mock.calls[0]![1]).toEqual(expect.objectContaining({ actor }))
  })

  it('returns no-such-browser for an unknown panelId without forwarding', async () => {
    const forward = vi.fn()
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward,
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    const res = await dispatchCateInvoke(s, 'cate.browser.back', { panelId: 'does-not-exist' })
    expect(res).toEqual({ ok: false, code: 'no-such-panel', message: 'Panel not found' })
    expect(forward).not.toHaveBeenCalled()
  })

  it('T-U-2.2.12 returns no-target distinguishable from no-host-window when no panelId is present', async () => {
    activeWindow.value = undefined
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    const res = await dispatchCateInvoke(s, 'cate.browser.back', {})
    expect(res).toEqual({ error: 'no-target', method: 'cate.browser.back' })
  })

  // --- Extension consent (first-party skips this; extensions must be prompted) --

  it('denies an extension browser call when the user rejects the consent prompt', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerPanel(win)
    state.scopes = ['browser']
    showMessageBox.mockResolvedValue({ response: 1 }) // Deny
    const res = await dispatchCateInvoke(extBrowserScope(), 'cate.browser.snapshot', { panelId })
    expect(res).toEqual({ error: 'consent-denied', method: 'cate.browser.snapshot' })
    // Denied before the forward — the target window is never touched.
    expect(send).not.toHaveBeenCalled()
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('forwards an extension browser call after the user allows consent', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerPanel(win)
    state.scopes = ['browser']
    // showMessageBox defaults to { response: 0 } (Allow) via beforeEach.
    const res = await dispatchCateInvoke(extBrowserScope(), 'cate.browser.snapshot', { panelId })
    // Passed consent and reached the forward (send throws → 'no-owner', not
    // 'consent-denied' / 'scope-denied').
    expect(res).not.toEqual({ error: 'consent-denied', method: 'cate.browser.snapshot' })
    expect(res).not.toEqual({ error: 'scope-denied', method: 'cate.browser.snapshot' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('prompts for browser consent only once per session for the same extension', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerPanel(win)
    state.scopes = ['browser']
    const s = extBrowserScope()
    await dispatchCateInvoke(s, 'cate.browser.snapshot', { panelId })
    // A second cate.browser.* call from the same extension reuses the grant.
    await dispatchCateInvoke(s, 'cate.browser.screenshot', { panelId })
    expect(showMessageBox).toHaveBeenCalledTimes(1) // no re-prompt
    expect(send).toHaveBeenCalledTimes(2) // both forwarded
  })

  // --- Addressed panel whose owner window is missing / destroyed ---------------

  it('returns no-host-window when the addressed browser panel’s owner window is missing', async () => {
    // Panel resolves to ownerWindowId 42, but the registry has no such window.
    windowPanelList.value = [{ panelId: 'browser-7', type: 'browser', ownerWindowId: 42 }]
    const forward = vi.fn()
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward,
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    const res = await dispatchCateInvoke(s, 'cate.browser.back', { panelId: 'browser-7' })
    expect(res).toEqual({ error: 'no-host-window', method: 'cate.browser.back' })
    expect(forward).not.toHaveBeenCalled()
  })

  it('returns no-host-window when the addressed browser panel’s owner window is destroyed', async () => {
    const send = vi.fn()
    windowPanelList.value = [{ panelId: 'browser-7', type: 'browser', ownerWindowId: 42 }]
    windowsById.set(42, { isDestroyed: () => true, webContents: { id: 7, send } })
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    const res = await dispatchCateInvoke(s, 'cate.browser.back', { panelId: 'browser-7' })
    expect(res).toEqual({ error: 'no-host-window', method: 'cate.browser.back' })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('dispatchCateInvoke — cate.terminal.* namespace', () => {
  function makeWin() {
    const send = vi.fn((..._args: unknown[]) => { throw new Error('no-reply') })
    return { win: { isDestroyed: () => false, webContents: { send } }, send }
  }

  const firstParty = (forward: InvokeScope['forward'] = vi.fn()): InvokeScope => ({
    extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward,
    caller: 'first-party', grantedScopes: ['terminal'],
    actorId: 'human:test', checkPanelClaim: () => null,
  })

  const nativeAgent = { id: 'cate-agent:ws:planner', displayName: 'Planner', kind: 'agent' }
  let hasCapability: MockInstance<typeof actorCapabilityStore.hasCapability>

  beforeEach(() => {
    hasCapability = vi.spyOn(actorCapabilityStore, 'hasCapability').mockReturnValue(false)
  })

  afterEach(() => hasCapability.mockRestore())

  it('denies an agent without spawn before creating a terminal-backed agent panel', async () => {
    actorStore.actorForSession.mockReturnValue(nativeAgent)
    const { win, send } = makeWin()
    activeWindow.value = win
    const invokeScope = {
      ...firstParty(), caller: 'cate-agent' as const, actorId: nativeAgent.id, actorSessionKey: 'planner-session',
    }

    const result = await dispatchCateInvoke(invokeScope, 'cate.terminal.spawn', {
      name: 'Deploy', creatorActorId: 'human:test',
    })

    expect(hasCapability).toHaveBeenCalledWith(nativeAgent.id, 'spawn')
    expect(result).toEqual({
      ok: false,
      code: 'capability-missing',
      message: expect.stringContaining(`${BRAND.pinned.cliCommand} panel create terminal`),
    })
    expect(send).not.toHaveBeenCalled()
    expect(upsertWindowPanel).not.toHaveBeenCalled()
  })

  it('allows a native agent to open a plain terminal without checking spawn', async () => {
    actorStore.actorForSession.mockReturnValue(nativeAgent)
    const forward = vi.fn(async () => ({ panelId: 'plain-terminal' }))
    const invokeScope = {
      ...firstParty(forward), caller: 'cate-agent' as const, actorId: nativeAgent.id,
      actorSessionKey: 'planner-session', grantedScopes: ['canvas'],
    } satisfies InvokeScope

    expect(await dispatchCateInvoke(invokeScope, 'cate.canvas.createPanel', { type: 'terminal' }))
      .toEqual({ panelId: 'plain-terminal' })
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({
      args: { type: 'terminal', creatorActorId: nativeAgent.id },
    }))
    expect(hasCapability).not.toHaveBeenCalled()
  })

  // Requirement: REQ-034: When a quick chat creates a terminal, the host shall place it beside its attached window.
  it('T-I-26.2.20 forwards an authenticated quick chat terminal create with its source as the placement group', async () => {
    const panelId = 'cate-direct:quick'
    const actorSessionKey = `cate-agent:${WS}:${panelId}`
    actorStore.actorForSession.mockReturnValue({ id: actorSessionKey, displayName: 'Quick chat', kind: 'agent' })
    attachedChatForSession.mockReturnValue({ attachedToPanelId: 'source' })
    const forward = vi.fn<InvokeScope['forward']>(async () => ({ panelId: 'plain-terminal' }))
    const agent = { ...scope(forward), caller: 'cate-agent' as const, panelId, actorId: actorSessionKey,
      actorSessionKey, grantedScopes: [...CATE_AGENT_GRANTED_SCOPES] }
    await dispatchCateInvoke(agent, 'cate.canvas.createPanel', { type: 'terminal' })
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({
      args: { type: 'terminal', creatorActorId: actorSessionKey, placementGroupId: 'source' },
    }))
  })

  it('T-U-2.5.10 terminal spawn routes to the active renderer and provisionally reports identity', async () => {
    hasCapability.mockReturnValue(true)
    settings.cliTerminalInputEnabled = true
    registerExtensionHandlers()
    const send = vi.fn((_channel: string, payload: { requestId: string }) => {
      ipcListeners.get('cate:hostActionReply')?.({}, {
        requestId: payload.requestId,
        ok: true,
        result: { panelId: 'terminal-new' },
      })
    })
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send } }

    const result = await dispatchCateInvoke(firstParty(), 'cate.terminal.spawn', {
      creatorActorId: 'agent:codex:a', name: 'shell', agentName: 'Researcher',
    })

    expect(result).toEqual({ panelId: 'terminal-new' })
    expect(hasCapability).toHaveBeenCalledWith('human:test', 'spawn')
    expect(send).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      args: expect.objectContaining({ creatorActorId: 'human:test' }),
    }))
    expect(upsertWindowPanel).toHaveBeenCalledWith(9, expect.objectContaining({
      panelId: 'terminal-new', type: 'terminal', creatorActorId: 'human:test', name: 'shell',
    }))
  })

  it('maps every cate.terminal.* method to the single `terminal` scope', () => {
    expect(requiredScopeFor('cate.terminal.read')).toBe('terminal')
    expect(requiredScopeFor('cate.terminal.type')).toBe('terminal')
    expect(requiredScopeFor('cate.terminal.press')).toBe('terminal')
  })

  it('denies a caller without the terminal scope', async () => {
    state.scopes = ['browser'] // no terminal
    activeWindow.value = makeWin().win
    expect(await dispatchCateInvoke(scope(), 'cate.terminal.read', {})).toEqual({
      error: 'scope-denied',
      method: 'cate.terminal.read',
    })
  })

  it('rejects unaddressed terminal reads before active-window routing', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    const res = await dispatchCateInvoke(firstParty(), 'cate.terminal.read', {})
    expect(res).toEqual({ error: 'no-target', method: 'cate.terminal.read' })
    expect(send).not.toHaveBeenCalled()
  })

  it('routes an explicit terminal panelId to that panel’s owner window', async () => {
    settings.cliTerminalInputEnabled = true
    const send = vi.fn((..._args: unknown[]) => { throw new Error('no-reply') })
    const ownerWin = { isDestroyed: () => false, webContents: { id: 7, send } }
    windowPanelList.value = [{ panelId: 'term-7', type: 'terminal', ownerWindowId: 42 }]
    windowsById.set(42, ownerWin)
    // Active window is a DIFFERENT window — the panelId must win over it.
    activeWindow.value = makeWin().win
    await dispatchCateInvoke(firstParty(), 'cate.terminal.press', { panelId: 'term-7', key: 'enter' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![1]).toEqual(
      expect.objectContaining({ method: 'cate.terminal.press', args: { panelId: 'term-7', key: 'enter' } }),
    )
  })

  it('returns no-such-terminal for an unknown or non-terminal panelId without forwarding', async () => {
    windowPanelList.value = [{ panelId: 'browser-7', type: 'browser', ownerWindowId: 42 }]
    const forward = vi.fn()
    expect(await dispatchCateInvoke(firstParty(forward), 'cate.terminal.read', { panelId: 'ghost' }))
      .toEqual({ ok: false, code: 'no-such-panel', message: 'Panel not found' })
    expect(await dispatchCateInvoke(firstParty(forward), 'cate.terminal.read', { panelId: 'browser-7' }))
      .toEqual({ error: 'no-such-terminal', method: 'cate.terminal.read' })
    expect(forward).not.toHaveBeenCalled()
  })

  // --- The cliTerminalInputEnabled gate (main-side, default off) ---------------

  it('refuses type/press while cliTerminalInputEnabled is off, saying how to enable it', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    windowPanelList.value = [{ panelId: 'term-7', type: 'terminal', ownerWindowId: 42 }]
    windowsById.set(42, win)
    for (const [method, args] of [
      ['cate.terminal.type', { panelId: 'term-7', text: 'ls' }],
      ['cate.terminal.press', { panelId: 'term-7', key: 'enter' }],
    ] as const) {
      expect(await dispatchCateInvoke(firstParty(), method, args)).toEqual({
        error: TERMINAL_INPUT_DISABLED(),
        method,
      })
    }
    // Refused at dispatch — the owner window is never touched.
    expect(send).not.toHaveBeenCalled()
    expect(TERMINAL_INPUT_DISABLED()).toMatch(/Global Settings → Terminal agents/)
  })

  it('read is NOT gated by the input setting', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    windowPanelList.value = [{ panelId: 'terminal-target', type: 'terminal', ownerWindowId: 42 }]
    windowsById.set(42, win)
    expect(settings.cliTerminalInputEnabled).toBe(false)
    await dispatchCateInvoke(firstParty(), 'cate.terminal.read', { panelId: 'terminal-target' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('refuses read while cliTerminalReadEnabled is off, saying how to enable it', async () => {
    settings.cliTerminalReadEnabled = false
    const { win, send } = makeWin()
    activeWindow.value = win
    expect(await dispatchCateInvoke(firstParty(), 'cate.terminal.read', {})).toEqual({
      error: TERMINAL_READ_DISABLED(),
      method: 'cate.terminal.read',
    })
    expect(send).not.toHaveBeenCalled()
    expect(TERMINAL_READ_DISABLED()).toMatch(/Global Settings → Terminal agents/)
  })

  it('rejects extension callers outright — the terminal surface is first-party only', async () => {
    // Everything else is in the extension's favor: enabled, terminal scope
    // declared, both toggles on. The caller check alone must refuse it.
    state.scopes = ['terminal']
    settings.cliTerminalReadEnabled = true
    settings.cliTerminalInputEnabled = true
    const { win, send } = makeWin()
    activeWindow.value = win
    for (const [method, args] of [
      ['cate.terminal.read', {}],
      ['cate.terminal.type', { panelId: 'term-7', text: 'ls' }],
      ['cate.terminal.press', { panelId: 'term-7', key: 'enter' }],
    ] as const) {
      expect(await dispatchCateInvoke(scope(), method, args)).toEqual({
        error: 'terminal-first-party-only',
        method,
      })
    }
    expect(send).not.toHaveBeenCalled()
  })

  it('forwards type once the setting is on', async () => {
    settings.cliTerminalInputEnabled = true
    const { win, send } = makeWin()
    activeWindow.value = win
    windowPanelList.value = [{ panelId: 'term-7', type: 'terminal', ownerWindowId: 42 }]
    windowsById.set(42, win)
    await dispatchCateInvoke(firstParty(), 'cate.terminal.type', { panelId: 'term-7', text: 'ls' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![1]).toEqual(
      expect.objectContaining({ method: 'cate.terminal.type', args: { panelId: 'term-7', text: 'ls' } }),
    )
  })
})

// =============================================================================
// TRUST-BOUNDARY CHARACTERIZATION
//
// First-party callers (interactive terminals + the pi agent, reaching dispatch
// through the per-workspace COOPERATE_API loopback) are DELIBERATELY trusted: they
// skip BOTH the extension-enabled/known gate (extensionHostHandlers.ts ~376-380) and
// the browser consent prompt (~408-412), and carry GRANTED_SCOPES that include
// `browser` instead of a manifest (workspaceHostApi.ts ~14-15, ~41-56). The
// bearer token is a per-workspace randomBytes(32) bound to loopback and injected
// into every terminal PTY's env, so anything spawned in a Cate terminal inherits
// it and can drive `cate.browser.*` on the user's live browser with no prompt.
//
// This is a product/security TRADEOFF ("trusted terminal"), not a missing check.
// These tests LOCK IN that intended behavior so an accidental future change to
// the caller guards is caught. If the tradeoff is ever revisited, these are the
// assertions to flip on purpose.
// =============================================================================
describe('dispatchCateInvoke — first-party trust boundary (characterization)', () => {
  function makeWin() {
    const send = vi.fn(() => { throw new Error('no-reply') })
    return { win: { isDestroyed: () => false, webContents: { send } }, send }
  }

  function registerBrowser(win: ReturnType<typeof makeWin>['win']) {
    windowPanelList.value = [{ panelId: 'browser-boundary', type: 'browser', ownerWindowId: 42 }]
    windowsById.set(42, win)
    return 'browser-boundary'
  }

  it('AUX-2.2.14 lets an actor create an explicitly new browser panel without an existing target', async () => {
    const { win, send } = makeWin()
    activeWindow.value = win
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', actorId: 'agent:codex:session-a', grantedScopes: ['browser'],
    }

    const result = await dispatchCateInvoke(s, 'cate.browser.open', {
      url: 'https://new.test', newPanel: true,
    })

    expect(result).not.toEqual({ error: 'no-target', method: 'cate.browser.open' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('T-U-2.5.01 provisionally reports browser creation identity before the debounced renderer report', async () => {
    registerExtensionHandlers()
    const send = vi.fn((_channel: string, payload: { requestId: string }) => {
      ipcListeners.get('cate:hostActionReply')?.({}, {
        requestId: payload.requestId,
        ok: true,
        result: { panelId: 'browser-new', url: 'https://new.test' },
      })
    })
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send } }
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'terminal', actorId: 'agent:codex:a', actorSessionKey: 'session-a',
      grantedScopes: ['browser'],
    }

    await dispatchCateInvoke(s, 'cate.browser.open', {
      url: 'https://new.test', newPanel: true,
      creatorActorId: 'agent:codex:a', name: 'Research',
    })

    expect(upsertWindowPanel).toHaveBeenCalledWith(9, expect.objectContaining({
      panelId: 'browser-new',
      creatorActorId: 'agent:codex:a',
      name: 'Research',
    }))
  })

  it('first-party callers intentionally bypass the enabled gate AND the browser consent prompt', async () => {
    // enabled=false would make a NON-first-party caller fail the enabled gate
    // outright — proving the first-party pass-through is the branch under test
    // (not just an incidentally-enabled extension).
    state.enabled = false
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerBrowser(win)
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    // A snapshot of the user's live, authenticated browser — the exact call the
    // trust boundary permits without a prompt.
    const res = await dispatchCateInvoke(s, 'cate.browser.snapshot', { panelId })
    // Reached the forward (send throws → resolved as a no-owner-style result),
    // so it was NOT stopped by the enabled gate, the scope gate, or consent.
    expect(res).not.toEqual({ error: 'not-enabled', method: 'cate.browser.snapshot' })
    expect(res).not.toEqual({ error: 'scope-denied', method: 'cate.browser.snapshot' })
    expect(res).not.toEqual({ error: 'consent-denied', method: 'cate.browser.snapshot' })
    expect(send).toHaveBeenCalledTimes(1)
    // The load-bearing assertion: no consent dialog was shown for first-party.
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('a non-first-party (extension) caller with no prior consent IS prompted and denied', async () => {
    // Same enabled state as above would matter, but here the extension is enabled
    // and holds the browser scope, so the ONLY remaining gate is consent — which
    // first-party skipped above. A fresh ext id avoids the once-per-session grant.
    state.enabled = true
    state.scopes = ['browser']
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerBrowser(win)
    showMessageBox.mockResolvedValue({ response: 1 }) // user clicks Deny
    const extScope: InvokeScope = {
      extensionId: 'cate.browser-boundary-ext', workspaceId: WS, panelId: PANEL, forward: vi.fn(),
    }
    const res = await dispatchCateInvoke(extScope, 'cate.browser.snapshot', { panelId })
    expect(res).toEqual({ error: 'consent-denied', method: 'cate.browser.snapshot' })
    // The prompt WAS shown (unlike first-party) and the browser was never touched.
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('the Browser → Control permission gates acting verbs but not reading ones', async () => {
    settings.cliBrowserControlEnabled = false
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerBrowser(win)
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: ['browser'],
    }
    expect(await dispatchCateInvoke(s, 'cate.browser.command', {
      command: ['click', '@s1e1'], panelId,
    })).toEqual({
      error: BROWSER_CONTROL_DISABLED(),
      method: 'cate.browser.command',
    })
    // Refused by the permission, not a prompt — and the browser was never touched.
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(BROWSER_CONTROL_DISABLED()).toMatch(/Global Settings → Terminal agents/)
    // Read stays allowed: the two halves are independent.
    await dispatchCateInvoke(s, 'cate.browser.readCommand', { command: ['snapshot', '-i'], panelId })
    expect(send).toHaveBeenCalledTimes(1)
    // The request-aware gate cannot be bypassed by using the read envelope.
    expect(await dispatchCateInvoke(s, 'cate.browser.readCommand', {
      command: ['click', '@s1e1'], panelId,
    })).toEqual({
      error: BROWSER_CONTROL_DISABLED(),
      method: 'cate.browser.readCommand',
    })
  })

  it('the Browser → Read permission gates snapshot/screenshot while Control stays on', async () => {
    settings.cliBrowserReadEnabled = false
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerBrowser(win)
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: ['browser'],
      actorId: 'human:test', checkPanelClaim: () => null,
    }
    expect(await dispatchCateInvoke(s, 'cate.browser.readCommand', {
      command: ['snapshot'], panelId,
    })).toEqual({
      error: BROWSER_READ_DISABLED(),
      method: 'cate.browser.readCommand',
    })
    expect(await dispatchCateInvoke(s, 'cate.browser.readCommand', {
      command: ['get', 'text', '@s1e1'], panelId,
    })).toEqual({
      error: BROWSER_READ_DISABLED(),
      method: 'cate.browser.readCommand',
    })
    expect(send).not.toHaveBeenCalled()
    expect(BROWSER_READ_DISABLED()).toMatch(/Global Settings → Terminal agents/)
    // Control is a separate grant and still goes through.
    await dispatchCateInvoke(s, 'cate.browser.command', { command: ['click', '@s1e1'], panelId })
    expect(send).toHaveBeenCalledTimes(1)
  })

  // --- The rest of the matrix: Panels, Editor, Notifications ------------------

  it('gates panel, editor and notification verbs on their own matrix cells', async () => {
    const { win } = makeWin()
    activeWindow.value = win
    windowPanelList.value = [{ panelId: 'p1', type: 'editor', ownerWindowId: 1 }]
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
      caller: 'first-party', grantedScopes: [...GRANTED_SCOPES],
    }

    // Each cell denies exactly its own half, naming itself in the error.
    settings.cliPanelReadEnabled = false
    expect(await dispatchCateInvoke(s, 'cate.panel.list', {})).toEqual({
      error: cliPermissionDenied(cliPermissionCellByKey('cliPanelReadEnabled')),
      method: 'cate.panel.list',
    })
    settings.cliPanelControlEnabled = false
    expect(await dispatchCateInvoke(s, 'cate.canvas.createPanel', { type: 'terminal' })).toEqual({
      error: cliPermissionDenied(cliPermissionCellByKey('cliPanelControlEnabled')),
      method: 'cate.canvas.createPanel',
    })
    settings.cliEditorControlEnabled = false
    expect(await dispatchCateInvoke(s, 'cate.editor.openFile', { path: '/a.ts' })).toEqual({
      error: cliPermissionDenied(cliPermissionCellByKey('cliEditorControlEnabled')),
      method: 'cate.editor.openFile',
    })
    settings.cliNotifyEnabled = false
    expect(await dispatchCateInvoke(s, 'cate.ui.notify', { message: 'hi' })).toEqual({
      error: cliPermissionDenied(cliPermissionCellByKey('cliNotifyEnabled')),
      method: 'cate.ui.notify',
    })
    expect(showOsNotification).not.toHaveBeenCalled()
  })

  it('gates agent observation and control on separate matrix cells', async () => {
    const forward = vi.fn(async () => [])
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: 'supervisor-1', forward,
      caller: 'first-party', grantedScopes: [...GRANTED_SCOPES],
    }

    settings.cliAgentReadEnabled = false
    expect(await dispatchCateInvoke(s, 'cate.codingAgent.list', {})).toEqual({
      error: cliPermissionDenied(cliPermissionCellByKey('cliAgentReadEnabled')),
      method: 'cate.codingAgent.list',
    })
    settings.cliAgentReadEnabled = true
    settings.cliAgentControlEnabled = false
    expect(await dispatchCateInvoke(s, 'cate.codingAgent.create', { prompt: 'Do it' })).toEqual({
      error: cliPermissionDenied(cliPermissionCellByKey('cliAgentControlEnabled')),
      method: 'cate.codingAgent.create',
    })
    expect(forward).not.toHaveBeenCalled()
  })

  it('does not let first-party callers change the user view with panel.focus', async () => {
    const forward = vi.fn()
    windowPanelList.value = [{ panelId: 'p1', type: 'editor', ownerWindowId: 1 }]
    const s: InvokeScope = {
      extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward,
      caller: 'first-party', grantedScopes: [...GRANTED_SCOPES],
    }

    expect(await dispatchCateInvoke(s, 'cate.panel.focus', { panelId: 'p1' })).toEqual({
      error: 'unsupported',
      method: 'cate.panel.focus',
    })
    expect(revealWindowPanel).not.toHaveBeenCalled()
    expect(forward).not.toHaveBeenCalled()
  })

  it('an unlisted verb in a covered namespace falls into that surface\'s Control cell', () => {
    // New verbs must fail into the stricter half rather than escaping the matrix.
    expect(cliPermissionForMethod('cate.browser.somethingNew')?.key).toBe('cliBrowserControlEnabled')
    expect(cliPermissionForMethod('cate.panel.somethingNew')?.key).toBe('cliPanelControlEnabled')
    expect(cliPermissionForMethod('cate.codingAgent.somethingNew')?.key).toBe('cliAgentControlEnabled')
    // Namespaces the matrix doesn't cover stay governed by scopes alone.
    expect(cliPermissionForMethod('cate.storage.get')).toBeUndefined()
    expect(cliPermissionForMethod('cate.version')).toBeUndefined()
  })

  it('CLI permissions do NOT affect extensions: a consented extension browses with both browser cells off', async () => {
    settings.cliBrowserControlEnabled = false
    settings.cliBrowserReadEnabled = false
    state.enabled = true
    state.scopes = ['browser']
    const { win, send } = makeWin()
    activeWindow.value = win
    const panelId = registerBrowser(win)
    showMessageBox.mockResolvedValue({ response: 0 }) // user clicks Allow
    const extScope: InvokeScope = {
      extensionId: 'cate.cli-toggle-boundary-ext', workspaceId: WS, panelId: PANEL, forward: vi.fn(),
    }
    const res = await dispatchCateInvoke(extScope, 'cate.browser.snapshot', { panelId })
    // Consent (the extension gate) ran and the forward was reached — the CLI
    // toggle never came into play for a non-first-party caller.
    expect(res).not.toEqual({ error: BROWSER_CONTROL_DISABLED(), method: 'cate.browser.snapshot' })
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('Phase 4.1 attributed ask host', () => {
  let dir: string
  const actor: Actor = { id: 'agent:asker', displayName: 'Researcher', kind: 'agent', color: '#123456', createdAt: '2026-09-13' }
  const askScope = (): InvokeScope => ({ ...scope(), panelId: 'terminal-asker', caller: 'terminal', actorSessionKey: 'asker-session', grantedScopes: ['coding-agent', 'ui'] })
  const args = { questions: [{ text: 'Which source?' }], reason: 'disambiguate-input' }
  beforeEach(() => {
    dir = makeTestTemp('ask-host-')
    interruptFixture.store = createInterruptStore({ userData: dir })
    actorStore.actorForSession.mockReturnValue(actor)
  })
  afterEach(() => { interruptFixture.store?.dispose(); interruptFixture.store = undefined; fs.rmSync(dir, { recursive: true, force: true }) })
  it('T-U-4.1.28 ui.notify uses the actor name and reveals its panel or focuses the captured owning window', async () => {
    expect(await dispatchCateInvoke(askScope(), 'cate.ui.notify', { message: 'Finished reading' })).toEqual({ ok: true })
    const panelNotification = showOsNotification.mock.calls.at(-1)![0]
    expect(panelNotification.title).toBe(actor.displayName)
    expect(panelNotification.body).toBe('Finished reading')
    expect(typeof panelNotification.onClick).toBe('function')
    panelNotification.onClick()
    expect(revealWindowPanel).toHaveBeenLastCalledWith('terminal-asker')
    const ownerWebContents = {}
    const owner = { id: 91, isDestroyed: () => false }
    browserWindowFromWebContents.mockReturnValue(owner)
    activeWindow.value = { id: 92, isDestroyed: () => false }
    expect(await dispatchCateInvoke({ ...askScope(), panelId: undefined, ownerWebContents: ownerWebContents as never }, 'cate.ui.notify', { message: 'No panel' })).toEqual({ ok: true })
    const windowNotification = showOsNotification.mock.calls.at(-1)![0]
    expect(windowNotification.title).toBe(actor.displayName)
    expect(typeof windowNotification.onClick).toBe('function')
    activeWindow.value = { id: 93, isDestroyed: () => false }
    focusWindow.mockClear()
    windowNotification.onClick()
    expect(focusWindow).toHaveBeenCalledExactlyOnceWith(owner)
  })
  it('T-U-5.3.07 cate.notify banners only after other agents stop working', async () => {
    let working = true
    interruptFixture.store!.dispose()
    interruptFixture.store = createInterruptStore({ userData: dir, isOtherAgentWorking: () => working })
    settings.notificationsEnabled = true
    settings.cliNotifyEnabled = true
    showOsNotification.mockClear()
    expect(await dispatchCateInvoke(askScope(), 'cate.notify', { message: 'During work' })).toMatchObject({ ok: true })
    expect(interruptFixture.store.list().at(-1)?.suppressed).toBe(true)
    expect(showOsNotification).not.toHaveBeenCalled()
    working = false
    expect(await dispatchCateInvoke(askScope(), 'cate.notify', { message: 'After work' })).toMatchObject({ ok: true })
    expect(interruptFixture.store.list().at(-1)?.suppressed).toBeUndefined()
    expect(showOsNotification).toHaveBeenCalledExactlyOnceWith({ title: actor.displayName, body: 'After work' })
  })
  it('T-U-4.1.29 notify is a pre-resolved passive log entry and banners require both existing settings', async () => {
    for (const notificationsEnabled of [false, true]) for (const cliNotifyEnabled of [false, true]) {
      settings.notificationsEnabled = notificationsEnabled
      settings.cliNotifyEnabled = cliNotifyEnabled
      showOsNotification.mockClear()
      const result = await dispatchCateInvoke(askScope(), 'cate.notify', { message: 'Done' })
      const record = interruptFixture.store!.list().at(-1)!
      expect(result).toEqual({ ok: true, id: record?.id })
      expect({ source: record.source, reason: record.reason, blocking: record.blocking, tier: record.tier, state: record.state, affordances: record.affordances, payload: record.payload })
        .toEqual({ source: 'notify', reason: 'inform', blocking: false, tier: 'passive', state: 'answered', affordances: {}, payload: { message: 'Done' } })
      expect(interruptFixture.store!.listPending()).toEqual([])
      expect(showOsNotification).toHaveBeenCalledTimes(notificationsEnabled && cliNotifyEnabled ? 1 : 0)
    }
    expect(interruptFixture.store!.list()).toHaveLength(4)
    actorStore.actorForSession.mockReturnValue(undefined)
    expect(await dispatchCateInvoke(askScope(), 'cate.notify', { message: 'No actor' })).toEqual({ ok: false, code: 'no-actor', message: `${BRAND.pinned.cliCommand} ask needs an agent identity. Run inside a ${BRAND.name} terminal with agent hooks, or see \`${BRAND.pinned.cliCommand} agent whoami\`.` })
    expect(interruptFixture.store!.list()).toHaveLength(4)
  })
  it('Pi notifications bypass terminal permissions while respecting global notifications', async () => {
    settings.cliEnabled = false
    settings.cliNotifyEnabled = false
    settings.notificationsEnabled = true
    const pi = { ...askScope(), caller: 'cate-agent' as const, grantedScopes: [...CATE_AGENT_GRANTED_SCOPES] }
    showOsNotification.mockClear()
    expect(await dispatchCateInvoke(pi, 'cate.notify', { message: 'Pi finished' })).toMatchObject({ ok: true })
    expect(showOsNotification).toHaveBeenCalledExactlyOnceWith({ title: actor.displayName, body: 'Pi finished' })
    settings.notificationsEnabled = false
    showOsNotification.mockClear()
    expect(await dispatchCateInvoke(pi, 'cate.notify', { message: 'Quiet Pi' })).toMatchObject({ ok: true })
    expect(showOsNotification).not.toHaveBeenCalled()
  })
  it('terminal notifications retain the terminal permission and global setting gates', async () => {
    settings.cliEnabled = true
    settings.notificationsEnabled = true
    settings.cliNotifyEnabled = false
    showOsNotification.mockClear()
    await dispatchCateInvoke(askScope(), 'cate.notify', { message: 'Quiet terminal' })
    expect(showOsNotification).not.toHaveBeenCalled()
    settings.cliNotifyEnabled = true
    await dispatchCateInvoke(askScope(), 'cate.notify', { message: 'Terminal finished' })
    expect(showOsNotification).toHaveBeenCalledExactlyOnceWith({ title: actor.displayName, body: 'Terminal finished' })
  })
  it('T-U-4.1.24 refuses an unattributed or disabled caller without writing a record', async () => {
    actorStore.actorForSession.mockReturnValue(undefined)
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.create', args)).toEqual({ ok: false, code: 'no-actor', message: `${BRAND.pinned.cliCommand} ask needs an agent identity. Run inside a ${BRAND.name} terminal with agent hooks, or see \`${BRAND.pinned.cliCommand} agent whoami\`.` })
    expect(interruptFixture.store!.list()).toEqual([])
    actorStore.actorForSession.mockReturnValue(actor)
    settings.cliAgentControlEnabled = false
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.create', args)).toEqual({ error: cliPermissionDenied(cliPermissionCellByKey('cliAgentControlEnabled')), method: 'cate.ask.create' })
    expect(interruptFixture.store!.list()).toEqual([])
  })
  it('T-U-4.1.25 only the creating actor can wait, including after resolution', async () => {
    const record = interruptFixture.store!.create({ actor, workspaceId: WS, source: 'cate-ask', payload: { questions: args.questions } })
    actorStore.actorForSession.mockReturnValue({ ...actor, id: 'agent:other' })
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: record.id, timeoutSeconds: 1 })).toEqual({ error: 'not found' })
    actorStore.actorForSession.mockReturnValue(actor)
    interruptFixture.store!.resolve(record.id, 'accept', { answer: { text: 'Archive' }, answeredBy: 'human:window:1' })
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: record.id, timeoutSeconds: 1 })).toEqual({ pending: false, resolution: 'accept', answer: { text: 'Archive' } })
  })
  it('T-U-5.3.05 REQ-042 cooperate ask JSON includes the other merged record IDs', async () => {
    const first = interruptFixture.store!.create({ actor, workspaceId: WS, source: 'cate-ask', payload: { questions: args.questions } })
    const second = interruptFixture.store!.create({ actor, workspaceId: WS, source: 'cate-ask', payload: { questions: args.questions } })
    const waiting = dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: second.id, timeoutSeconds: 1 })
    interruptFixture.store!.resolve(first.id, 'accept', { answer: { text: 'Archive' }, answeredBy: 'human:one' })
    expect(await waiting).toEqual({ pending: false, resolution: 'accept', answer: { text: 'Archive' }, mergedWith: [first.id] })
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: first.id })).toMatchObject({ mergedWith: [second.id] })
  })
  it('T-U-4.1.26 records the caller terminal and visible concerned panel resolved by id or name', async () => {
    windowPanelList.value = [
      { panelId: 'browser-archive', workspaceId: WS, type: 'browser', name: 'Archive', url: 'https://archive.example', browserJar: 'research', ownerWindowId: 3 },
      { panelId: 'private', workspaceId: WS, type: 'browser', name: 'Private', url: 'https://private.example', browserJar: 'authenticated', ownerWindowId: 3 },
    ]
    for (const panelId of ['browser-archive', 'ARCHIVE']) {
      const result = await dispatchCateInvoke(askScope(), 'cate.ask.create', { ...args, panelId }) as { id: string }
      expect(typeof result.id).toBe('string')
      const record = interruptFixture.store!.get(result.id)!
      expect({ source: record.source, askerPanelId: record.askerPanelId, surfaceId: record.surfaceId, actor: record.actor })
        .toEqual({ source: 'cate-ask', askerPanelId: 'terminal-asker', surfaceId: 'browser-archive', actor: { id: actor.id, displayName: actor.displayName, kind: actor.kind, color: actor.color } })
    }
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.create', { ...args, panelId: 'private' })).toEqual({ ok: false, code: 'usage', message: 'panel not found' })
    expect(interruptFixture.store!.list()).toHaveLength(2)
  })

  it('Phase 16: cooperate ask --panel resolves a panel the renderer shows before its debounced report reaches main', async () => {
    activeWindow.value = { id: 9, isDestroyed: () => false }
    upsertWindowPanel.mockImplementation((ownerWindowId, panel) => { windowPanelList.value.push({ ...panel, ownerWindowId }) })
    const forward = vi.fn(async () => [
      { panelId: 'fresh-board', type: 'kanban', title: 'Partial send', owner: null, focused: true },
      { panelId: 'fresh-private', type: 'browser', title: 'Private', browserJar: 'authenticated', focused: false },
    ])
    expect(windowPanelList.value).toEqual([])
    const result = await dispatchCateInvoke({ ...askScope(), forward }, 'cate.ask.create', { ...args, panelId: 'fresh-board' }) as { id: string }
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({ method: 'cate.panel.list', workspaceId: WS }))
    expect(interruptFixture.store!.get(result.id)).toMatchObject({ surfaceId: 'fresh-board', askerPanelId: 'terminal-asker' })
    expect(upsertWindowPanel).toHaveBeenCalledWith(9, expect.objectContaining({ panelId: 'fresh-board', type: 'kanban', title: 'Partial send', workspaceId: WS }))
    // A fresh panel the caller may not see stays hidden, and a known panel is never re-read.
    expect(await dispatchCateInvoke({ ...askScope(), forward }, 'cate.ask.create', { ...args, panelId: 'fresh-private' })).toEqual({ ok: false, code: 'usage', message: 'panel not found' })
    forward.mockClear()
    await dispatchCateInvoke({ ...askScope(), forward }, 'cate.ask.create', { ...args, panelId: 'fresh-board' })
    expect(forward).not.toHaveBeenCalled()
    expect(await dispatchCateInvoke({ ...askScope(), forward }, 'cate.ask.create', { ...args, panelId: 'missing' })).toEqual({ ok: false, code: 'usage', message: 'panel not found' })
  })

  it('AUX-4.1.32 bounds pending waits and hides records from another workspace', async () => {
    expect(requiredScopeFor('cate.ask.create')).toBe('coding-agent')
    expect(requiredScopeFor('cate.ask.wait')).toBe('coding-agent')
    expect(forwardTimeoutMs('cate.ask.wait')).toBe(65_000)
    const pending = interruptFixture.store!.create({ actor, workspaceId: WS, source: 'cate-ask', payload: { questions: args.questions } })
    const foreignWorkspace = interruptFixture.store!.create({ actor, workspaceId: 'ws-2', source: 'cate-ask', payload: { questions: args.questions } })
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: foreignWorkspace.id, timeoutSeconds: 0.001 })).toEqual({ error: 'not found' })
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: pending.id, timeoutSeconds: 0.001 })).toEqual({ pending: true })

    const waiting = dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: pending.id, timeoutSeconds: 60 })
    interruptFixture.store!.resolve(pending.id, 'timeout')
    expect(await waiting).toEqual({ pending: false, resolution: 'timeout' })
    expect(await dispatchCateInvoke(askScope(), 'cate.ask.wait', { id: pending.id, timeoutSeconds: 61 }))
      .toEqual({ ok: false, code: 'usage', message: 'timeoutSeconds must be at most 60' })
  })

  it('AUX-4.1.33 resolves Acquire by unique prefix and derives its site from the visible browser', async () => {
    windowPanelList.value = [
      { panelId: 'browser-archive', workspaceId: WS, type: 'browser', name: 'Archive', url: 'https://archive.example/login', browserJar: 'research', ownerWindowId: 3 },
    ]
    interruptFixture.store!.dispose()
    interruptFixture.store = createInterruptStore({
      userData: dir,
      validateAcquire(input) {
        const panel = windowPanelList.value.find(candidate => candidate.panelId === input.surfaceId)
        return panel?.url ? { surfaceId: panel.panelId, site: new URL(panel.url).host } : undefined
      },
    })

    const result = await dispatchCateInvoke(askScope(), 'cate.ask.create', {
      questions: [{ text: 'Log in' }], reason: 'acquire', panelId: 'browser-ar', tier: 'critical',
    }) as { id: string }
    const record = interruptFixture.store.get(result.id)!
    expect(record.surfaceId).toBe('browser-archive')
    expect(record.payload).toEqual({ site: 'archive.example', panelId: 'browser-archive' })
    expect(record.tier).toBe('timeSensitive')
    expect(logger.warn).toHaveBeenCalledWith('[interrupts] ignored caller-supplied tier for cate.ask.create')
  })
})

describe('T-U-5.1.06 lock host permission surface', () => {
  it('requires an actor and gates read/control under Agents', async () => {
    const lockScope: InvokeScope = { ...scope(), caller: 'terminal', actorSessionKey: 'lock-test', grantedScopes: ['coding-agent'] }
    actorStore.actorForSession.mockReturnValue(undefined)
    expect(await dispatchCateInvoke(lockScope, 'cate.lock.list', {})).toMatchObject({ code: 'no-actor' })
    settings.cliAgentReadEnabled = false
    expect(await dispatchCateInvoke(lockScope, 'cate.lock.list', {})).toMatchObject({ code: 'disabled' })
    settings.cliAgentControlEnabled = false
    expect(await dispatchCateInvoke(lockScope, 'cate.lock.acquire', { resource: 'x' })).toMatchObject({ code: 'disabled' })
  })
})

describe('phase 6.1 workspace host routing', () => {
  const status = { indexed: 1, total: 2, failed: 1, failures: [{ path: '/home/me/work/bad.doc', reason: 'unsupported-format' }] }
  beforeEach(() => {
    vi.mocked(getWorkspaceInfo).mockReturnValue({ rootPath: 'cooperate-runtime://srv_test/home/me/work' } as ReturnType<typeof getWorkspaceInfo>)
    settings.cliWorkspaceReadEnabled = true
    workspaceRuntime.workspaceSearch.mockResolvedValue({ hits: [{ path: '/home/me/work/good.pdf', section: 'p2', sectionLabel: 'p. 2', snippet: 'needle', score: 0.7 }], stats: status })
    workspaceRuntime.workspaceRead.mockResolvedValue({ sourcePath: '/home/me/work/good.pdf', format: 'pdf', text: 'needle', sections: [] })
    workspaceRuntime.workspaceStatus.mockResolvedValue(status)
    workspaceRuntime.workspaceOutline.mockResolvedValue({ metadata: { sourcePath: '/home/me/work/good.pdf', format: 'pdf' }, sections: [] })
  })
  afterEach(() => { vi.mocked(getWorkspaceInfo).mockReturnValue({ rootPath: '/ws/root' } as ReturnType<typeof getWorkspaceInfo>) })
  it('reads an explicitly attached external PDF only for its agent', async () => {
    const path = await import('node:path')
    const { grantExternalAttachments } = await import('../../agent/main/externalAttachments')
    const pdf = path.resolve('src/runtime/extract/fixtures/workspace-two-pages.pdf')
    vi.mocked(getWorkspaceInfo).mockReturnValue({ rootPath: '/ws/root' } as ReturnType<typeof getWorkspaceInfo>)
    const actor = { id: 'agent:attachment', displayName: 'Agent', kind: 'agent' }
    actorStore.actorForSession.mockReturnValue(actor)
    await grantExternalAttachments(actor.id, [pdf])
    const caller = { ...scope(), caller: 'cate-agent' as const, actorSessionKey: 'attachment-session', grantedScopes: ['workspace.read'] }
    expect(await dispatchCateInvoke(caller, 'cate.workspace.read', { path: pdf, section: 'p2' })).toMatchObject({ format: 'pdf', text: expect.stringContaining('second page') })
    actorStore.actorForSession.mockReturnValue({ ...actor, id: 'agent:other' })
    expect(await dispatchCateInvoke(caller, 'cate.workspace.read', { path: pdf })).toMatchObject({ error: 'Path outside workspace' })
  })
  it('T-I-030: dispatches on the workspace file host with scope and encodes remote hit/failure/read/outline paths', async () => {
    const result = await dispatchCateInvoke(scope(), 'cate.workspace.search', { query: 'needle' })
    // A remote workspace has no boards or maps, so no item folders.
    expect(workspaceRuntime.workspaceSearch).toHaveBeenCalledWith('/home/me/work', { query: 'needle', itemFolders: [], chats: [], artifacts: [] }, { scopeId: WS })
    expect(result).toMatchObject({ hits: [{ path: 'cooperate-runtime://srv_test/home/me/work/good.pdf' }], stats: { failures: [{ path: 'cooperate-runtime://srv_test/home/me/work/bad.doc', reason: 'unsupported-format' }] } })
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: 'good.pdf', section: 'p2' })).toMatchObject({ sourcePath: 'cooperate-runtime://srv_test/home/me/work/good.pdf', text: 'needle' })
    expect(workspaceRuntime.workspaceRead).toHaveBeenCalledWith('/home/me/work', '/home/me/work/good.pdf', 'p2', { scopeId: WS })
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.outline', { path: 'cooperate-runtime://srv_test/home/me/work/good.pdf' })).toMatchObject({ metadata: { sourcePath: 'cooperate-runtime://srv_test/home/me/work/good.pdf' } })
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.status', {})).toMatchObject({ indexed: 1, total: 2, failed: 1 })
  })
  it('T-E-002 T-U-033: canonical search-hit paths under an aliased root reach read/outline after file-host validation', async () => {
    vi.mocked(getWorkspaceInfo).mockReturnValue({ rootPath: '/selected/alias' } as ReturnType<typeof getWorkspaceInfo>)
    workspaceValidate.mockResolvedValue('/real/work')
    workspaceRuntime.workspaceRead.mockResolvedValue({ sourcePath: '/real/work/doc.txt', format: 'text', text: 'needle', sections: [] })
    workspaceRuntime.workspaceOutline.mockResolvedValue({ metadata: { sourcePath: '/real/work/doc.txt', format: 'text' }, sections: [] })
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: '/real/work/doc.txt' })).toMatchObject({ sourcePath: '/real/work/doc.txt', text: 'needle' })
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.outline', { path: '/real/work/doc.txt' })).toMatchObject({ metadata: { sourcePath: '/real/work/doc.txt' } })
    expect(workspaceValidate).toHaveBeenCalledWith('/selected/alias', undefined, WS)
    expect(workspaceRuntime.workspaceRead).toHaveBeenCalledWith('/selected/alias', '/real/work/doc.txt', undefined, { scopeId: WS })
    workspaceRuntime.workspaceRead.mockClear()
    for (const file of ['/elsewhere/doc.txt', '../work/doc.txt']) {
      expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: file })).toMatchObject({ error: 'Path outside workspace' })
    }
    expect(workspaceRuntime.workspaceRead).not.toHaveBeenCalled()
    workspaceValidate.mockImplementation(async file => file)
  })
  it('T-U-034/035: scope and first-party workspace permission reject reads; runtime and traversal escapes fail in-band', async () => {
    for (const verb of ['search', 'read', 'status', 'outline']) expect(requiredScopeFor(`cate.workspace.${verb}`)).toBe('workspace.read')
    state.scopes = []
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.status', {})).toMatchObject({ error: expect.stringContaining('scope') })
    state.scopes = ['workspace.read']
    settings.cliWorkspaceReadEnabled = false
    expect(await dispatchCateInvoke({ ...scope(), caller: 'first-party' }, 'cate.workspace.status', {})).toMatchObject({ error: expect.stringContaining('workspace-read-disabled') })
    settings.cliWorkspaceReadEnabled = true
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: '../secret.pdf' })).toMatchObject({ error: 'Path outside workspace' })
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: 'cooperate-runtime://other/home/me/work/good.pdf' })).toMatchObject({ error: 'Path addresses another runtime' })
    workspaceRuntime.workspaceSearch.mockRejectedValueOnce(new Error('index unreadable'))
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.search', { query: 'needle' })).toEqual({ error: 'index unreadable', method: 'cate.workspace.search' })
  })
})

describe('chat search through the API', () => {
  const agentActor = { id: 'cate-agent:ws:cate-direct:mine', kind: 'agent' as const, displayName: 'Pi' }
  beforeEach(() => {
    settings.cliWorkspaceReadEnabled = true
    state.scopes = ['workspace.read']
    chatScope.calls = []
    chatScope.agentSearch = true
    workspaceRuntime.workspaceSearch.mockResolvedValue({ hits: [], stats: { indexed: 0, total: 0, failed: 0, failures: [] } })
    workspaceRuntime.workspaceRead.mockResolvedValue({ sourcePath: `/ws/root/${TEST_PROJECT_DIR}/chats/shared`, format: 'chat', text: 'You · 2026-11-02 10:00\nhello', sections: [] })
  })
  afterEach(() => { chatScope.chats = [] })

  it('T-U-006: a caller\'s own chat list is ignored; the scope is built for the calling agent', async () => {
    actorStore.actorForSession.mockReturnValue(agentActor)
    chatScope.chats = [{ id: 'shared', title: 'Shared' }]
    await dispatchCateInvoke({ ...scope(), caller: 'terminal', actorSessionKey: 'pi-session' }, 'cate.workspace.search', { query: 'needle', chats: [{ id: 'evil', title: 'Evil', transcript: `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/mcp.json` }], kinds: ['chat'] })
    const options = workspaceRuntime.workspaceSearch.mock.calls.at(-1)![1] as { chats: unknown; kinds: unknown }
    expect(options.chats).toEqual([{ id: 'shared', title: 'Shared' }])
    expect(options.kinds).toEqual(['chat'])
    expect(chatScope.calls.at(-1)).toEqual([WS, { kind: 'api', actor: agentActor }, undefined, undefined])
  })

  it('T-I-011: an agent\'s search returns an artifact with its id and label and no path or snippet; its own artifact list is ignored', async () => {
    actorStore.actorForSession.mockReturnValue(agentActor)
    artifactScope.artifacts = [{ id: 'art_1a2b3c', label: 'Vendor comparison', folder: 'artifacts/vendor-comparison' }]
    workspaceRuntime.workspaceSearch.mockResolvedValue({
      hits: [
        { path: `/ws/root/${TEST_PROJECT_DIR}/artifacts/art_1a2b3c`, section: '', sectionLabel: '', score: 1, snippet: '', artifact: { id: 'art_1a2b3c', label: 'Vendor comparison' } },
        { path: '/ws/root/notes.md', section: 's1', sectionLabel: 'Notes', score: 0.4, snippet: 'vendor list', line: 2 },
      ],
      stats: { indexed: 1, total: 1, failed: 0, failures: [] }, kindCounts: { file: 1, board: 0, map: 0, chat: 0, artifact: 1 },
    })
    try {
      for (const mode of ['rank', 'literal'] as const) {
        const result = await dispatchCateInvoke({ ...scope(), caller: 'terminal', actorSessionKey: 'pi-session' }, 'cate.workspace.search',
          { query: 'vendor', mode, kinds: ['artifact', 'file'], artifacts: [{ id: 'art_ffffff', label: 'Injected', folder: 'src' }] }) as { hits: unknown[]; kindCounts: unknown }
        const options = workspaceRuntime.workspaceSearch.mock.calls.at(-1)![1] as { artifacts: unknown; kinds: unknown; mode: unknown }
        expect(options.artifacts).toEqual(artifactScope.artifacts)
        expect(options).toMatchObject({ kinds: ['artifact', 'file'], mode })
        expect(result.hits[0]).toEqual({ path: '', section: '', sectionLabel: '', score: 1, snippet: '', artifact: { id: 'art_1a2b3c', label: 'Vendor comparison' } })
        expect(result.hits[1]).toMatchObject({ path: '/ws/root/notes.md', snippet: 'vendor list' })
        expect(result.kindCounts).toEqual({ file: 1, board: 0, map: 0, chat: 0, artifact: 1 })
      }
    } finally { artifactScope.artifacts = [] }
  })

  it('T-U-014: reading a chat the caller cannot find is refused; a visible one is read', async () => {
    actorStore.actorForSession.mockReturnValue(agentActor)
    chatScope.chats = [{ id: 'shared', title: 'Shared' }, { id: 'secret', title: 'Secret', hidden: true }]
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: `${TEST_PROJECT_DIR}/chats/secret`, section: 'p000001' })).toMatchObject({ error: 'Chat not available' })
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: `${TEST_PROJECT_DIR}/chats/unknown` })).toMatchObject({ error: 'Chat not available' })
    workspaceRuntime.workspaceRead.mockClear()
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.read', { path: `${TEST_PROJECT_DIR}/chats/shared`, section: 'p000001' })).toMatchObject({ format: 'chat' })
    expect(workspaceRuntime.workspaceRead).toHaveBeenCalledWith('/ws/root', `/ws/root/${TEST_PROJECT_DIR}/chats/shared`, 'p000001', { scopeId: WS })
  })

  it('T-U-015 (host side): cate.workspace.chatSearch reports the workspace setting', async () => {
    expect(requiredScopeFor('cate.workspace.chatSearch')).toBe('workspace.read')
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.chatSearch', {})).toEqual({ enabled: true })
    chatScope.agentSearch = false
    expect(await dispatchCateInvoke(scope(), 'cate.workspace.chatSearch', {})).toEqual({ enabled: false })
  })
})

// ---------------------------------------------------------------------------
// Context Service — cate.context.get (REQ-029, REQ-030)
// ---------------------------------------------------------------------------

describe('cate.context.get', () => {
  const envelope = {
    capturedAt: '2026-09-21T10:00:00.000Z',
    path: [{ kind: 'workspace', id: WS, label: 'Cate' }, { kind: 'board', id: 'b-1', label: 'Plan', detail: { truncated: false } }],
    rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' }, location: null },
  }
  const held = { envelope, seq: 3, source: 'readout', assemblyMs: 2, windowId: 1, readoutFocused: false }

  beforeEach(async () => {
    lastFocusedWindow.value = undefined
    broadcastToAll.mockClear()
    const { clearLastCapture } = await import('../context/lastCapture')
    clearLastCapture()
  })

  it('T-U-045 needs no scope, the API version is 9, and the default call answers from the held capture without a forward', async () => {
    expect(requiredScopeFor('cate.context.get')).toBeNull()
    expect(await dispatchCateInvoke(scope(), 'cate.version', undefined)).toBe(9)
    const forward = vi.fn()
    state.scopes = []
    // The live branch forwards through the window registry, not
    // ctx.forward — so the spies that can fail are the windows' own `send`.
    const dockSend = vi.fn()
    const mainSend = vi.fn()
    activeWindow.value = { isDestroyed: () => false, webContents: { send: mainSend } }
    lastFocusedWindow.value = { isDestroyed: () => false, webContents: { send: dockSend } }
    expect(await dispatchCateInvoke(scope(forward), 'cate.context.get', {})).toMatchObject({ capture: null, live: false })
    const { receiveCapture } = await import('../context/lastCapture')
    receiveCapture(held)
    const answer = await dispatchCateInvoke(scope(forward), 'cate.context.get', {}) as { capture: unknown; live: boolean; keys: Record<string, { readout: string; copy: string }> }
    expect(answer.capture).toEqual(envelope)
    expect(answer.live).toBe(false)
    expect(answer.keys.darwin).toEqual({ readout: '⌃⌘E', copy: '⌃⌘C' })
    expect(answer.keys.linux).toEqual({ readout: 'Ctrl+Alt+E', copy: 'Ctrl+Alt+C' })
    expect(forward).not.toHaveBeenCalled()
    expect(mainSend).not.toHaveBeenCalled()
    expect(dockSend).not.toHaveBeenCalled()
    activeWindow.value = undefined
  })

  it('T-I-011 a live call forwards to the last-focused window of either type (a dock window when that was last), falling back to the active main window', async () => {
    registerExtensionHandlers()
    const liveEnvelope = { ...envelope, capturedAt: '2026-09-21T10:05:00.000Z' }
    const answer = (send: ReturnType<typeof vi.fn>) => send.mockImplementation((_channel: string, payload: { requestId: string; method: string; args: unknown }) => {
      ipcListeners.get('cate:hostActionReply')?.({}, { requestId: payload.requestId, ok: true, result: liveEnvelope })
    })
    const dockSend = vi.fn(); answer(dockSend)
    const mainSend = vi.fn(); answer(mainSend)
    const dock = { isDestroyed: () => false, webContents: { send: dockSend } }
    const main = { isDestroyed: () => false, webContents: { send: mainSend } }
    activeWindow.value = main
    lastFocusedWindow.value = dock
    const { receiveCapture, getLastCapture } = await import('../context/lastCapture')
    receiveCapture(held)

    const scopeForward = vi.fn()
    const live = await dispatchCateInvoke(scope(scopeForward), 'cate.context.get', { live: true }) as { capture: unknown; live: boolean }
    expect(live.capture).toEqual(liveEnvelope)
    expect(live.live).toBe(true)
    expect(dockSend).toHaveBeenCalledTimes(1)
    expect(dockSend.mock.calls[0][1]).toMatchObject({ method: 'cate.context.get', args: { live: true } })
    expect(mainSend).not.toHaveBeenCalled()
    expect(scopeForward).not.toHaveBeenCalled()
    // A live read never replaces the held capture (REQ-009 AC7).
    expect(getLastCapture()?.envelope).toEqual(envelope)

    // The record is gone → the active main window answers.
    lastFocusedWindow.value = undefined
    const fallback = await dispatchCateInvoke(scope(scopeForward), 'cate.context.get', { live: true }) as { capture: unknown }
    expect(fallback.capture).toEqual(liveEnvelope)
    expect(mainSend).toHaveBeenCalledTimes(1)

    // No window at all → a forward error, not a capture.
    activeWindow.value = undefined
    expect(await dispatchCateInvoke(scope(scopeForward), 'cate.context.get', { live: true })).toEqual({ error: 'no-host-window', method: 'cate.context.get' })
  })
})


describe('agent close validation across owner windows', () => {
  it('resolves Larry on the first close call, reports human ownership, then closes after handback', async () => {
    const { CATE_HOST_FORWARD_REPLY } = await import('../../shared/ipc-channels')
    registerExtensionHandlers()
    const actor = { id: 'lead', kind: 'agent', displayName: 'Lead' } as Actor
    actorStore.actorForSession.mockReturnValue(actor); actorStore.getActor.mockReturnValue(actor)
    const panelId = '2e0b61bb-bee2-4ee0-8a65-9efe2ec4425a'
    windowPanelList.value = [{ panelId, type: 'cateAgent', title: 'larry', name: 'Larry worker',
      workerIdentity: { actorId: 'larry-actor', displayName: 'Researcher Larry' }, workspaceId: WS, ownerWindowId: 7 }]
    const send = vi.fn((_channel: string, payload: { requestId: string }) => queueMicrotask(() =>
      ipcListeners.get(CATE_HOST_FORWARD_REPLY)!({ sender: { id: 77 } }, { requestId: payload.requestId, ok: true, result: { ok: true } })))
    windowsById.set(7, { isDestroyed: () => false, webContents: { id: 77, send } })
    let humanOwns = true
    const checkPanelClaim = vi.fn(() => humanOwns ? { ok: false as const, code: 'claim-held-by-human', message: 'Human owns Larry' } : null)
    const caller = { ...scope(), caller: 'cate-agent' as const, actorSessionKey: 'lead-session', grantedScopes: ['panel'], checkPanelClaim }
    for (const target of [panelId, '2e0b61bb', 'larry', 'Larry worker', 'Researcher Larry']) {
      expect(await dispatchCateInvoke(caller, 'cate.panel.close', { panelId: target })).toMatchObject({ code: 'claim-held-by-human' })
      expect(checkPanelClaim).toHaveBeenLastCalledWith(panelId, actor)
    }
    expect(send).not.toHaveBeenCalled()
    humanOwns = false
    expect(await dispatchCateInvoke(caller, 'cate.panel.close', { panelId: 'larry' })).toEqual({ ok: true })
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][1]).toMatchObject({ args: { panelId } })
    expect(removeWindowPanel).toHaveBeenCalledWith(panelId)
  })

  it('panel.close by agent: an agent\'s cate.panel.close is noted for the journal with its actor until the panel leaves, then forgotten', async () => {
    const { CATE_HOST_FORWARD_REPLY } = await import('../../shared/ipc-channels')
    const { takePanelCloser } = await import('../journal/panelClosers')
    registerExtensionHandlers()
    const actor = { id: 'cate-agent:ws-1:synthetic-session', kind: 'agent', displayName: 'Lead' } as Actor
    actorStore.actorForSession.mockReturnValue(actor); actorStore.getActor.mockReturnValue(actor)
    const panelId = '5b1d0c3e-6f1a-4d1e-9c55-0d6f6a1b2c3d'
    windowPanelList.value = [{ panelId, type: 'terminal', title: 'Synthetic terminal', workspaceId: WS, ownerWindowId: 7 }]
    const send = vi.fn((_channel: string, payload: { requestId: string }) => queueMicrotask(() =>
      ipcListeners.get(CATE_HOST_FORWARD_REPLY)!({ sender: { id: 77 } }, { requestId: payload.requestId, ok: true, result: { ok: true } })))
    windowsById.set(7, { isDestroyed: () => false, webContents: { id: 77, send } })
    const seen: unknown[] = []
    removeWindowPanel.mockImplementationOnce((id: string) => { seen.push(takePanelCloser(id, true)) })
    const caller = { ...scope(), caller: 'cate-agent' as const, actorSessionKey: 'lead-session', grantedScopes: ['panel'], checkPanelClaim: vi.fn(() => null) }
    expect(await dispatchCateInvoke(caller, 'cate.panel.close', { panelId })).toEqual({ ok: true })
    expect(seen).toEqual([{ by: 'agent', actor: 'cate-agent:ws-1:synthetic-session' }])
    expect(takePanelCloser(panelId, true)).toEqual({ by: 'unknown' })
  })

  it('rejects ambiguous visible titles and hides invisible or foreign close targets', async () => {
    const actor = { id: 'lead', kind: 'agent', displayName: 'Lead' } as Actor
    actorStore.actorForSession.mockReturnValue(actor)
    windowPanelList.value = [
      { panelId: 'larry-one', type: 'cateAgent', title: 'larry', workspaceId: WS, ownerWindowId: 7 },
      { panelId: 'larry-two', type: 'cateAgent', title: 'larry', workspaceId: WS, ownerWindowId: 7 },
      { panelId: 'hidden', type: 'browser', title: 'Secret', browserJar: 'authenticated', workspaceId: WS, ownerWindowId: 7 },
      { panelId: 'foreign', type: 'cateAgent', title: 'Elsewhere', workspaceId: 'other', ownerWindowId: 7 },
    ]
    const checkPanelClaim = vi.fn(() => null)
    const caller = { ...scope(), caller: 'cate-agent' as const, actorSessionKey: 'lead-session', grantedScopes: ['panel'], checkPanelClaim }
    expect(await dispatchCateInvoke(caller, 'cate.panel.close', { panelId: 'larry' })).toMatchObject({ code: 'ambiguous-panel' })
    expect(await dispatchCateInvoke(caller, 'cate.panel.close', { panelId: 'Secret' })).toMatchObject({ code: 'no-such-panel' })
    expect(await dispatchCateInvoke(caller, 'cate.panel.close', { panelId: 'hidden' })).toMatchObject({ code: 'no-such-panel' })
    expect(await dispatchCateInvoke(caller, 'cate.panel.close', { panelId: 'Elsewhere' })).toMatchObject({ code: 'no-such-panel' })
    expect(checkPanelClaim).not.toHaveBeenCalled()
  })

  it('refuses running workers before forwarding or evicting the panel', async () => {
    const actor = { id: 'lead', kind: 'agent', displayName: 'Lead' } as Actor
    actorStore.actorForSession.mockReturnValue(actor)
    actorStore.getActor.mockReturnValue(actor)
    windowPanelList.value = [{ panelId: 'worker-host', type: 'cateAgent', workspaceId: WS, ownerWindowId: 7 }]
    const denied = { ok: false, error: 'agent-running', code: 'agent-running', actorId: 'worker' }
    checkAgentPanelClose.mockResolvedValue(denied)
    const forward = vi.fn()
    const result = await dispatchCateInvoke({ ...scope(forward), caller: 'cate-agent', actorSessionKey: 'lead-session', grantedScopes: ['panel'], checkPanelClaim: () => null }, 'cate.panel.close', { panelId: 'worker-host' })
    expect(result).toEqual(denied)
    expect(forward).not.toHaveBeenCalled()
    expect(removeWindowPanel).not.toHaveBeenCalled()
  })

  it('revalidates only for the owning renderer and reports canceled detached closure without eviction', async () => {
    const { ipcMain } = await import('electron')
    const { CATE_PANEL_CLOSE_VALIDATE, CATE_HOST_FORWARD_REPLY } = await import('../../shared/ipc-channels')
    registerExtensionHandlers()
    const validate = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === CATE_PANEL_CLOSE_VALIDATE)![1]
    const actor = { id: 'lead', kind: 'agent', displayName: 'Lead' } as Actor
    actorStore.actorForSession.mockReturnValue(actor); actorStore.getActor.mockReturnValue(actor)
    windowPanelList.value = [{ panelId: 'worker-host', type: 'cateAgent', workspaceId: WS, ownerWindowId: 7 }]
    const send = vi.fn()
    windowsById.set(7, { isDestroyed: () => false, webContents: { id: 77, send } })
    const pending = dispatchCateInvoke({ ...scope(), caller: 'cate-agent', actorSessionKey: 'lead-session', grantedScopes: ['panel'], checkPanelClaim: () => null }, 'cate.panel.close', { panelId: 'worker-host' })
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    const payload = send.mock.calls[0][1]
    expect(payload.args.validateClose).toBe(true)
    expect(await validate({ sender: { id: 88 } } as never, payload.requestId, ['worker-host'])).toMatchObject({ ok: false })
    checkAgentPanelClose.mockResolvedValue({ code: 'panel-not-owned' })
    expect(await validate({ sender: { id: 77 } } as never, payload.requestId, ['worker-host'])).toEqual({ ok: false, error: 'panel-not-owned' })
    ipcListeners.get(CATE_HOST_FORWARD_REPLY)!({ sender: { id: 77 } }, { requestId: payload.requestId, ok: false, error: 'panel-not-owned' })
    expect(await pending).toEqual({ error: 'panel-not-owned' })
    expect(removeWindowPanel).not.toHaveBeenCalled()
    expect(await validate({ sender: { id: 77 } } as never, payload.requestId, ['worker-host'])).toMatchObject({ ok: false })
  })
})

const conversationReader = vi.hoisted(() => vi.fn(async (_workspace: string, _panel: string, _args: unknown) => ({ ok: true, messages: [{ role: 'user', text: 'Human question' }] })))
vi.mock('../agents/panelMessages', () => ({ getPanelMessages: conversationReader }))
it('reads another visible Pi conversation by name without ownership and enforces read scope and workspace', async () => {
  conversationReader.mockClear()
  windowPanelList.value = [{ panelId: 'larry-panel', name: 'Larry', type: 'cateAgent', workspaceId: WS, ownerWindowId: 1 }]
  const checkPanelClaim = vi.fn(() => ({ ok: false as const, code: 'claim-held-by-human', message: 'Human owns this panel' }))
  const caller = { ...scope(), caller: 'cate-agent' as const, grantedScopes: ['panel'], checkPanelClaim }
  expect(await dispatchCateInvoke(caller, 'cate.panel.messages', { panelId: 'Larry' })).toMatchObject({ ok: true, messages: [{ text: 'Human question' }] })
  expect(conversationReader).toHaveBeenCalledWith(WS, 'larry-panel', { panelId: 'Larry' })
  expect(checkPanelClaim).not.toHaveBeenCalled()
  expect(requiredScopeFor('cate.panel.messages')).toBe('panel')
  settings.cliPanelReadEnabled = false
  expect(await dispatchCateInvoke(caller, 'cate.panel.messages', { panelId: 'Larry' })).toMatchObject({ ok: true })
  settings.cliPanelReadEnabled = true
  expect(await dispatchCateInvoke({ ...caller, grantedScopes: [] }, 'cate.panel.messages', { panelId: 'Larry' })).toMatchObject({ error: 'scope-denied' })
  expect(await dispatchCateInvoke({ ...caller, workspaceId: 'other' }, 'cate.panel.messages', { panelId: 'larry-panel' })).toMatchObject({ code: 'no-such-panel' })
  windowPanelList.value[0].type = 'browser'
  windowPanelList.value[0].browserJar = 'authenticated'
  expect(await dispatchCateInvoke(caller, 'cate.panel.messages', { panelId: 'Larry' })).toMatchObject({ code: 'no-such-panel' })
  expect(conversationReader).toHaveBeenCalledTimes(2)
})

it('records an authorized workspace document read and leaves a refused read out of agent history', async () => {
  const actor = { id: 'pi:workspace-read-regression', kind: 'agent', host: 'pi', workspaceId: WS, displayName: 'Reader' } as Actor
  actorStore.actorForSession.mockReturnValue(actor)
  workspaceRuntime.workspaceRead.mockResolvedValue({ sourcePath: '/ws/root/report.md', format: 'text', text: 'Private body', sections: [] })
  const caller = { ...scope(), caller: 'cate-agent' as const, actorSessionKey: 'reader-session', grantedScopes: ['workspace.read'] }
  expect(await dispatchCateInvoke(caller, 'cate.workspace.read', { path: 'report.md' })).toMatchObject({ sourcePath: '/ws/root/report.md' })
  await vi.waitFor(() => expect(agentHistory.get(actor.id).files).toHaveLength(1))
  expect(agentHistory.get(actor.id).files[0]).toMatchObject({ path: '/ws/root/report.md', marker: 'read', live: undefined })
  expect(JSON.stringify(agentHistory.get(actor.id))).not.toContain('Private body')
  settings.cliWorkspaceReadEnabled = false
  await dispatchCateInvoke(caller, 'cate.workspace.read', { path: 'secret.md' })
  expect(agentHistory.get(actor.id).files).toHaveLength(1)
})

it('excludes execution errors and claim refusals from resource history', async () => {
  const actor = { id: 'pi:panel-recording-regression', kind: 'agent', host: 'pi', workspaceId: WS, displayName: 'Panel User' } as Actor
  actorStore.actorForSession.mockReturnValue(actor)
  windowPanelList.value = [{ panelId: 'target', type: 'editor', title: 'Draft', ownerWindowId: 1 }]
  let complete!: (value: { ok: boolean; error?: string }) => void
  const forward = vi.fn(() => new Promise<{ ok: boolean; error?: string }>(resolve => { complete = resolve }))
  const caller = { ...scope(forward), caller: 'cate-agent' as const, actorSessionKey: 'panel-session', grantedScopes: ['panel'], checkPanelClaim: () => null }
  const pending = dispatchCateInvoke(caller, 'cate.panel.setTitle', { panelId: 'target', title: 'Revised' })
  await vi.waitFor(() => expect(agentHistory.get(actor.id).resources[0]?.live).toBe('write'))
  complete({ ok: false, error: 'execution-failed' })
  await pending
  expect(agentHistory.get(actor.id).resources).toEqual([])
  const refused = await dispatchCateInvoke({ ...caller, checkPanelClaim: () => ({ ok: false, code: 'claim-held-by-human', message: 'Human owns this panel' }) }, 'cate.panel.setTitle', { panelId: 'target', title: 'Refused' })
  expect(refused).toMatchObject({ code: 'claim-held-by-human' })
  expect(forward).toHaveBeenCalledTimes(1)
  expect(agentHistory.get(actor.id).resources).toEqual([])
})

it('T-U-041: an artifact a chat creates or opens joins its Resources as artifact:<id>; a terminal caller and a failed call record nothing', async () => {
  const actor = { id: 'pi:artifact-recording', kind: 'agent', host: 'pi', workspaceId: WS, displayName: 'Chat' } as Actor
  actorStore.actorForSession.mockReturnValue(actor)
  windowPanelList.value = [{ panelId: 'viewer', workspaceId: WS, type: 'artifact', artifactId: 'art_1a2b3c', title: 'Vendor comparison', ownerWindowId: 1 }]
  // The service reports the artifact only for create, open and show that succeeded.
  artifactHost.run = (operation, _args, context) => {
    if (operation === 'open' || operation === 'create') context.recordAccess?.({ id: 'art_1a2b3c', name: 'Vendor comparison' })
    return operation === 'screenshot' ? { ok: false, code: 'not-found', message: 'gone' } : { ok: true, id: 'art_1a2b3c' }
  }
  const caller = { ...scope(), caller: 'cate-agent' as const, actorSessionKey: 'artifact-session', grantedScopes: ['coding-agent'] }
  try {
    expect(await dispatchCateInvoke(caller, 'cate.artifact.list', {})).toMatchObject({ ok: true })
    expect(await dispatchCateInvoke(caller, 'cate.artifact.screenshot', { artifact: 'art_1a2b3c' })).toMatchObject({ ok: false })
    expect(agentHistory.get(actor.id).resources).toEqual([])
    expect(await dispatchCateInvoke(caller, 'cate.artifact.open', { artifact: 'art_1a2b3c' })).toMatchObject({ ok: true })
    expect(agentHistory.get(actor.id).resources).toEqual([expect.objectContaining({
      key: 'artifact:art_1a2b3c', type: 'artifact', name: 'Vendor comparison', access: 'write', open: true, panelId: 'viewer', live: undefined,
      history: [expect.objectContaining({ kind: 'write', via: { tool: 'cate.artifact.open', detail: 'Vendor comparison' } })],
    })])
    // A terminal agent (not a chat) has no Resources list.
    const terminal = { id: 'terminal:artifact-recording', kind: 'agent', host: 'claude-code', workspaceId: WS, displayName: 'Terminal' } as unknown as Actor
    actorStore.actorForSession.mockReturnValue(terminal)
    expect(await dispatchCateInvoke({ ...caller, actorSessionKey: 'terminal-session' }, 'cate.artifact.create', { label: 'Vendor comparison' })).toMatchObject({ ok: true })
    expect(agentHistory.get(terminal.id).resources).toEqual([])
  } finally { artifactHost.run = undefined }
})

it('T-U-036 INV-11 recording adds no await before dispatch: a recorded call reaches its handler synchronously', async () => {
  const actor = { id: 'pi-test', kind: 'agent', host: 'pi', workspaceId: WS, displayName: 'Pi' }
  actorStore.getActor.mockReturnValue(actor)
  windowPanelList.value = [{ panelId: PANEL, workspaceId: WS, type: 'terminal', title: 'Shell', ownerWindowId: 1 }]
  const forward = vi.fn(async () => ({ ok: true }))
  const resource = vi.spyOn(agentHistory, 'resource')
  try {
    const pending = dispatchCateInvoke({ ...scope(forward), actorId: actor.id, checkPanelClaim: () => null }, 'cate.panel.setTitle', { panelId: PANEL, title: 'Shell' })
    // No microtask has run yet: any await added ahead of dispatch fails here.
    expect(forward).toHaveBeenCalledOnce()
    await pending
    // …and the call really was recorded, so the recording path was exercised.
    expect(resource).toHaveBeenCalled()
  } finally { resource.mockRestore() }
})
it('T-U-036 a throwing history writer cannot replace a successful dispatched panel result', async () => {
  const { agentHistory } = await import('../agents/agentHistoryRuntime')
  const history = vi.spyOn(agentHistory, 'resource').mockImplementation(() => { throw Error('History unavailable') })
  const actor = { id: 'pi-test', kind: 'agent', host: 'pi', workspaceId: WS, displayName: 'Pi' }
  actorStore.getActor.mockReturnValue(actor)
  windowPanelList.value = [{ panelId: PANEL, workspaceId: WS, type: 'terminal', title: 'Shell', ownerWindowId: 1 }]
  try {
    const result = await dispatchCateInvoke({ ...scope(vi.fn(async () => ({ ok: true }))), actorId: actor.id, checkPanelClaim: () => null }, 'cate.panel.setTitle', { panelId: PANEL, title: 'Shell' })
    expect(result).toEqual({ ok: true })
    expect(history).toHaveBeenCalled()
  } finally { history.mockRestore() }
})

describe('what is left of the catalog (Extensions REQ-048.3)', () => {
  it('T-U-122: starting up fetches no catalog, also when an older profile still names a source', async () => {
    const { extensionManager } = await import('./ExtensionManager')
    const manager = extensionManager as unknown as { refresh: ReturnType<typeof vi.fn>; refreshCatalog: ReturnType<typeof vi.fn>; getCatalogSources: ReturnType<typeof vi.fn> }
    manager.refresh.mockClear(); manager.refreshCatalog.mockClear()
    registerExtensionHandlers()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(manager.refresh).toHaveBeenCalledTimes(1)
    expect(manager.getCatalogSources()).toHaveLength(1)
    expect(manager.refreshCatalog).not.toHaveBeenCalled()
  })

  it('T-U-122: main answers no channel that installs from a catalog, adds a local folder, or switches an extension on', async () => {
    const { ipcMain } = await import('electron')
    vi.mocked(ipcMain.handle).mockClear()
    registerExtensionHandlers()
    const handled = vi.mocked(ipcMain.handle).mock.calls.map(([channel]) => channel)
    expect(handled).toEqual(expect.arrayContaining(['extension:list', 'extension:proxyUrl']))
    for (const gone of ['extension:enable', 'extension:disable', 'extension:addSideload', 'extension:removeSideload', 'extension:catalogRefresh', 'extension:install',
      'extension:uninstall', 'extension:reinstall', 'extension:update', 'extension:addCatalogSource', 'extension:removeCatalogSource', 'extension:catalogSources']) expect(handled, gone).not.toContain(gone)
  })
})

describe('a panel being rendered for a screenshot (Extensions REQ-026.3, .4)', () => {
  const SHOT = 'shot_0a1b2c3d4e5f'
  const rendered = (forward: InvokeScope['forward'] = vi.fn()): InvokeScope => ({ ...scope(forward), panelId: SHOT })
  beforeEach(() => { showOsNotification.mockClear(); kv.clear(); panelKv.clear(); extensionDataCalls.length = 0 })

  it('T-I-005: a notification it asks for is not shown, and it is answered as if it was', async () => {
    expect(await dispatchCateInvoke(rendered(), 'cate.ui.notify', { message: 'Loaded', level: 'info' })).toEqual({ ok: true })
    expect(await dispatchCateInvoke(rendered(), 'cate.notify', { message: 'Loaded' })).toEqual({ ok: true })
    expect(showOsNotification).not.toHaveBeenCalled()
    // The same call from a panel the user has open does notify.
    expect(await dispatchCateInvoke(scope(), 'cate.ui.notify', { message: 'Loaded', level: 'info' })).toEqual({ ok: true })
    expect(showOsNotification).toHaveBeenCalledTimes(1)
  })

  it('T-I-006: what it stores is not saved, and it can still read what is stored', async () => {
    kv.set('density', 'compact')
    expect(await dispatchCateInvoke(rendered(), 'cate.storage.set', { key: 'density', value: 'roomy' })).toEqual({ ok: true })
    expect(await dispatchCateInvoke(rendered(), 'cate.storage.delete', { key: 'density' })).toEqual({ ok: true })
    expect(await dispatchCateInvoke(rendered(), 'cate.storage.panel.set', { key: 'mark', value: 'x' })).toEqual({ ok: true })
    expect(kv.get('density')).toBe('compact')
    expect(panelKv.size).toBe(0)
    expect(await dispatchCateInvoke(rendered(), 'cate.storage.get', { key: 'density' })).toBe('compact')
    expect(await dispatchCateInvoke(rendered(), 'cate.version', undefined)).toBe(9)
  })

  it('T-I-005: nothing it asks for reaches a window: no panel is made, closed or driven', async () => {
    const forward = vi.fn(async () => ({ ok: true }))
    for (const [method, args] of [
      ['cate.canvas.createPanel', { type: 'editor' }], ['cate.editor.openFile', { path: 'README.md' }], ['cate.panel.close', { panelId: PANEL }],
      ['cate.panel.list', {}],
    ] as const) {
      expect(await dispatchCateInvoke(rendered(forward), method, args), method).toEqual({ error: 'not-in-screenshot', method })
    }
    // What its extension has no scope for is refused as it always is.
    for (const method of ['cate.browser.open', 'cate.agent.open', 'cate.terminal.write']) {
      expect(await dispatchCateInvoke(rendered(forward), method, {}), method).toMatchObject({ error: expect.any(String) })
    }
    expect(forward).not.toHaveBeenCalled()
  })

  it('T-I-005: its data, its context and extension.open still go to the extension data service, as that panel', async () => {
    expect(await dispatchCateInvoke(rendered(), 'cate.data.records', { item: 'itm_000000' })).toEqual({ reached: 'data.records' })
    expect(await dispatchCateInvoke(rendered(), 'cate.extension.open', { target: 'itm_000000' })).toEqual({ reached: 'extension.open' })
    expect(await dispatchCateInvoke(rendered(), 'cate.panel.context', undefined)).toEqual({ item: null, record: null, readOnly: null })
    expect(extensionDataCalls.map(call => [call.kind, call.command, call.host.caller, call.host.panelId])).toEqual([['data', 'records', 'extension', SHOT], ['extension', 'open', 'extension', SHOT]])
  })

  it('T-I-005: an agent or a terminal is not a rendered panel, whatever panel id it carries', async () => {
    expect(await dispatchCateInvoke({ ...rendered(), caller: 'terminal' }, 'cate.ui.notify', { message: 'Done' })).toEqual({ ok: true })
    expect(showOsNotification).toHaveBeenCalledTimes(1)
  })
})


describe('extension panels in cate.panel.list (Extensions REQ-054)', () => {
  type Reported = (typeof windowPanelList.value)[number]
  const reported = (panel: Record<string, unknown>) => panel as unknown as Reported
  beforeEach(() => {
    extensionPanelItems.byId.clear(); extensionPanelItems.asked.length = 0; extensionPanelItems.fails = false
    extensionPanelItems.byId.set('itm_7c2e19', { id: 'itm_7c2e19', name: 'Vendor renewal', kind: 'board' })
    extensionPanelItems.byId.set('itm_51d0aa', { id: 'itm_51d0aa', name: 'Q1 planning', kind: 'board' })
  })
  afterEach(() => { windowPanelList.value = [] })

  it('T-U-137: an extension panel\'s row carries its extension and the item it shows; other rows are as they were', async () => {
    windowPanelList.value = [
      reported({ panelId: 'pnl_board', type: 'extension', title: 'Vendor renewal', workspaceId: WS, ownerWindowId: 1, extensionId: 'sticky-board', extensionItemId: 'itm_7c2e19', focused: true }),
      reported({ panelId: 'pnl_detached', type: 'extension', title: 'Q1 planning', workspaceId: WS, ownerWindowId: 2, extensionId: 'sticky-board', extensionItemId: 'itm_51d0aa' }),
    ]
    // The calling window's own rows: the panel's extension and item id ride on the row until main names the item.
    const forward = vi.fn(async () => [
      { panelId: 'local-editor', type: 'editor', title: 'a.ts', focused: false, filePath: '/ws/root/a.ts' },
      { panelId: 'pnl_board', type: 'extension', title: 'Vendor renewal', focused: true, extensionId: 'sticky-board', extensionItemId: 'itm_7c2e19' },
    ])
    const rows = await dispatchCateInvoke(scope(forward), 'cate.panel.list', {}) as Array<Record<string, unknown>>
    expect(rows[0]).toEqual({ panelId: 'local-editor', type: 'editor', title: 'a.ts', focused: false, filePath: '/ws/root/a.ts' })
    expect(rows[1]).toEqual({ panelId: 'pnl_board', type: 'extension', title: 'Vendor renewal', focused: true, extensionId: 'sticky-board', item: { id: 'itm_7c2e19', name: 'Vendor renewal', kind: 'board' } })
    // A panel in another window comes from main's own list, and says the same.
    expect(rows[2]).toMatchObject({ panelId: 'pnl_detached', type: 'extension', extensionId: 'sticky-board', item: { id: 'itm_51d0aa', name: 'Q1 planning', kind: 'board' } })
    for (const row of rows) expect(row).not.toHaveProperty('extensionItemId')
    expect(rows[0]).not.toHaveProperty('item')
    expect(extensionPanelItems.asked).toEqual([[WS, 'itm_7c2e19'], [WS, 'itm_51d0aa']])
  })

  it('T-U-137: a panel the window has not reported yet is named from its own row', async () => {
    const forward = vi.fn(async () => [{ panelId: 'pnl_new', type: 'extension', title: 'Q1 planning', focused: true, extensionId: 'sticky-board', extensionItemId: 'itm_51d0aa' }])
    expect(await dispatchCateInvoke(scope(forward), 'cate.panel.list', {})).toEqual([
      { panelId: 'pnl_new', type: 'extension', title: 'Q1 planning', focused: true, extensionId: 'sticky-board', item: { id: 'itm_51d0aa', name: 'Q1 planning', kind: 'board' } },
    ])
  })

  it('T-U-137: item is null once the item is deleted, for a panel that shows none, and when the item cannot be read', async () => {
    windowPanelList.value = [
      reported({ panelId: 'pnl_deleted', type: 'extension', title: 'Old board', workspaceId: WS, ownerWindowId: 1, extensionId: 'sticky-board', extensionItemId: 'itm_000000' }),
      reported({ panelId: 'pnl_legacy', type: 'extension', title: 'Kitchen Sink', workspaceId: WS, ownerWindowId: 1, extensionId: 'cate.kitchensink' }),
    ]
    const rows = await dispatchCateInvoke(scope(vi.fn(async () => [])), 'cate.panel.list', {}) as Array<Record<string, unknown>>
    expect(rows.map(row => [row.panelId, row.extensionId, row.item])).toEqual([['pnl_deleted', 'sticky-board', null], ['pnl_legacy', 'cate.kitchensink', null]])
    // The legacy panel has no item to look up.
    expect(extensionPanelItems.asked).toEqual([[WS, 'itm_000000']])

    extensionPanelItems.fails = true
    windowPanelList.value = [reported({ panelId: 'pnl_board', type: 'extension', title: 'Vendor renewal', workspaceId: WS, ownerWindowId: 1, extensionId: 'sticky-board', extensionItemId: 'itm_7c2e19' })]
    expect(await dispatchCateInvoke(scope(vi.fn(async () => [])), 'cate.panel.list', {})).toEqual([expect.objectContaining({ panelId: 'pnl_board', extensionId: 'sticky-board', item: null })])
  })

  it('T-U-137: CatePanelInfo types the two fields', () => {
    const row: import('../../shared/extension-host-api').CatePanelInfo = { panelId: 'pnl_board', type: 'extension', title: 'Vendor renewal', focused: false, extensionId: 'sticky-board', item: { id: 'itm_7c2e19', name: 'Vendor renewal', kind: 'board' } }
    const none: import('../../shared/extension-host-api').CatePanelInfo = { ...row, item: null }
    expect([row.item?.kind, none.item]).toEqual(['board', null])
  })
})

// Video Support Test Plan §4.5.1 (REQ-017): the cate.media.* family.
describe('dispatchCateInvoke — cate.media.* (Video Support)', () => {
  const firstParty = (): InvokeScope => ({
    extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
    caller: 'first-party', grantedScopes: [...GRANTED_SCOPES],
    actorId: 'human:test', checkPanelClaim: () => null,
  })
  const replying = (result: unknown, seen: unknown[] = []) => vi.fn((_channel: string, payload: { requestId: string; method: string; args: unknown }) => {
    seen.push(payload)
    ipcListeners.get('cate:hostActionReply')?.({}, { requestId: payload.requestId, ok: true, result })
  })

  it('T-U-040 maps cate.media.* to the media scope, grants it to every first-party agent, and adds no CLI permission row', () => {
    for (const verb of ['open', 'control', 'playRange', 'state', 'frame', 'transcript']) {
      expect(requiredScopeFor(`cate.media.${verb}`)).toBe('media')
      expect(cliPermissionForMethod(`cate.media.${verb}`)).toBeUndefined()
    }
    expect(GRANTED_SCOPES).toContain('media')
    expect(CATE_AGENT_GRANTED_SCOPES).toContain('media')
  })

  it('T-U-040 a caller without the media scope is denied', async () => {
    state.scopes = ['browser']
    expect(await dispatchCateInvoke(scope(), 'cate.media.state', { path: 'a.mp4' })).toEqual({ error: 'scope-denied', method: 'cate.media.state' })
  })

  it('T-U-041 a media call waits up to 30 s for the owning window (opening a panel and loading metadata)', async () => {
    const { forwardTimeoutMs } = await import('./extensionHostHandlers')
    expect(forwardTimeoutMs('cate.media.open')).toBe(30_000)
    expect(forwardTimeoutMs('cate.media.state')).toBe(30_000)
    expect(forwardTimeoutMs('cate.editor.openFile')).toBe(10_000)
  })

  it('T-U-041 a panelId call routes to the window that owns the panel, not the active one', async () => {
    registerExtensionHandlers()
    const seen: unknown[] = []
    const send = replying({ panelId: 'doc-7', open: true }, seen)
    windowPanelList.value = [{ panelId: 'doc-7', type: 'document', ownerWindowId: 42 }]
    windowsById.set(42, { isDestroyed: () => false, webContents: { id: 42, send } })
    const activeSend = vi.fn()
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send: activeSend } }
    const result = await dispatchCateInvoke(firstParty(), 'cate.media.state', { panelId: 'doc-7' })
    expect(result).toEqual({ panelId: 'doc-7', open: true })
    expect(activeSend).not.toHaveBeenCalled()
    expect(seen[0]).toEqual(expect.objectContaining({ method: 'cate.media.state', args: { panelId: 'doc-7' } }))
  })

  it('T-U-041 a panelId that is not a document panel gives not-media-panel without forwarding', async () => {
    const send = vi.fn()
    windowPanelList.value = [{ panelId: 'term-1', type: 'terminal', ownerWindowId: 42 }]
    windowsById.set(42, { isDestroyed: () => false, webContents: { id: 42, send } })
    expect(await dispatchCateInvoke(firstParty(), 'cate.media.control', { panelId: 'term-1', action: 'play' }))
      .toEqual({ error: 'not-media-panel', method: 'cate.media.control' })
    expect(await dispatchCateInvoke(firstParty(), 'cate.media.control', { panelId: 'ghost', action: 'play' }))
      .toEqual({ error: 'not-media-panel', method: 'cate.media.control' })
    expect(send).not.toHaveBeenCalled()
  })

  it('T-U-041 a path call goes to the active window and follows a redirect to the owning window', async () => {
    registerExtensionHandlers()
    const activeSeen: unknown[] = []
    const ownerSeen: unknown[] = []
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send: replying({ redirectPanelId: 'doc-7' }, activeSeen) } }
    windowPanelList.value = [{ panelId: 'doc-7', type: 'document', ownerWindowId: 42 }]
    windowsById.set(42, { isDestroyed: () => false, webContents: { id: 42, send: replying({ state: { time: 4 } }, ownerSeen) } })
    const result = await dispatchCateInvoke(firstParty(), 'cate.media.control', { path: 'rec/colors.mp4', action: 'seek', value: 4 })
    expect(result).toEqual({ state: { time: 4 } })
    expect(activeSeen).toHaveLength(1)
    expect(ownerSeen[0]).toEqual(expect.objectContaining({ args: { path: 'rec/colors.mp4', action: 'seek', value: 4, creatorActorId: 'human:test', panelId: 'doc-7' } }))
  })

  it('T-U-041 a redirect to a panel that has since closed is re-sent to the same window with noRedirect', async () => {
    registerExtensionHandlers()
    const seen: Array<{ args: Record<string, unknown> }> = []
    const answers = [{ redirectPanelId: 'doc-gone' }, { state: { time: 0 } }]
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send: vi.fn((_channel: string, payload: { requestId: string; args: Record<string, unknown> }) => {
      seen.push(payload)
      ipcListeners.get('cate:hostActionReply')?.({}, { requestId: payload.requestId, ok: true, result: answers.shift() })
    }) } }
    windowPanelList.value = []
    expect(await dispatchCateInvoke(firstParty(), 'cate.media.state', { path: 'rec/colors.mp4' })).toEqual({ state: { time: 0 } })
    expect(seen.map(p => p.args)).toEqual([{ path: 'rec/colors.mp4' }, { path: 'rec/colors.mp4', noRedirect: true }])
  })

  it('T-U-041 open records the calling actor as creator and reports a new panel at once', async () => {
    registerExtensionHandlers()
    const seen: unknown[] = []
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send: replying({ panelId: 'doc-new', created: true, state: { path: '/ws/rec/colors.mp4' } }, seen) } }
    windowPanelList.value = []
    const result = await dispatchCateInvoke(firstParty(), 'cate.media.open', { path: 'rec/colors.mp4' })
    expect(result).toEqual(expect.objectContaining({ panelId: 'doc-new', created: true }))
    expect(seen[0]).toEqual(expect.objectContaining({ args: { path: 'rec/colors.mp4', creatorActorId: 'human:test' } }))
    expect(upsertWindowPanel).toHaveBeenCalledWith(9, expect.objectContaining({ panelId: 'doc-new', type: 'document', title: 'colors.mp4' }))
  })

  it.each([
    ['cate.media.control', { path: 'rec/colors.mp4', action: 'play' }],
    ['cate.media.playRange', { path: 'rec/colors.mp4', from: 1, to: 2 }],
  ] as const)('T-U-041 %s on a path with no panel records the caller as creator and reports the new panel, as open does', async (method, args) => {
    registerExtensionHandlers()
    const seen: unknown[] = []
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send: replying({ panelId: 'doc-new', created: true, state: { path: '/ws/rec/colors.mp4' } }, seen) } }
    windowPanelList.value = []
    vi.mocked(upsertWindowPanel).mockClear()
    await dispatchCateInvoke(firstParty(), method, { ...args })
    expect(seen[0]).toEqual(expect.objectContaining({ args: { ...args, creatorActorId: 'human:test' } }))
    expect(upsertWindowPanel).toHaveBeenCalledWith(9, expect.objectContaining({ panelId: 'doc-new', type: 'document', creatorActorId: 'human:test' }))
  })

  it('T-U-041 state never passes a creator: it cannot open a panel', async () => {
    registerExtensionHandlers()
    const seen: unknown[] = []
    activeWindow.value = { id: 9, isDestroyed: () => false, webContents: { id: 9, send: replying({ open: false }, seen) } }
    await dispatchCateInvoke(firstParty(), 'cate.media.state', { path: 'rec/colors.mp4' })
    expect(seen[0]).toEqual(expect.objectContaining({ args: { path: 'rec/colors.mp4' } }))
  })
  // Video Support Test Plan §4.5.6 (REQ-030): the shared show action on a media file.
  describe('cate.show on a video or audio file (REQ-030)', () => {
    const answering = (answers: Record<string, unknown>, seen: Array<{ method: string; args: Record<string, unknown> }>) =>
      vi.fn((_channel: string, payload: { requestId: string; method: string; args: Record<string, unknown> }) => {
        seen.push(payload)
        ipcListeners.get('cate:hostActionReply')?.({}, { requestId: payload.requestId, ok: true, result: answers[payload.method] })
      })
    const host = (answers: Record<string, unknown>) => {
      registerExtensionHandlers()
      const seen: Array<{ method: string; args: Record<string, unknown> }> = []
      const win = { id: 9, isDestroyed: () => false, webContents: { id: 9, send: answering(answers, seen) } }
      activeWindow.value = win
      windowsById.set(9, win)
      windowPanelList.value = [{ panelId: 'doc-1', type: 'document', workspaceId: WS, ownerWindowId: 9, filePath: '/ws/rec/colors.mp4' }]
      return seen
    }

    it('T-U-057 opens the file at the time through cate.media.open, pauses a playing player, and shows the panel', async () => {
      const seen = host({
        'cate.media.open': { panelId: 'doc-1', created: false, state: { time: 4, timeLabel: '0:04', duration: 6, playing: true } },
        'cate.media.control': { panelId: 'doc-1', state: { time: 4.02, timeLabel: '0:04', duration: 6, playing: false } },
        'cate.show': { ok: true, panelShown: true, targetShown: true },
      })
      const result = await dispatchCateInvoke(firstParty(), 'cate.show', { kind: 'file', id: 'rec/colors.mp4', at: '0:04' })
      expect(result).toEqual({ ok: true, panelId: 'doc-1', panelShown: true, targetShown: true, time: 4.02, timeLabel: '0:04' })
      expect(seen.map(call => call.method)).toEqual(['cate.media.open', 'cate.media.control', 'cate.show'])
      expect(seen[0].args).toEqual({ path: 'rec/colors.mp4', at: '0:04', creatorActorId: 'human:test' })
      expect(seen[1].args).toEqual(expect.objectContaining({ panelId: 'doc-1', action: 'pause' }))
      expect(seen[2].args).toEqual(expect.objectContaining({ kind: 'panel', id: 'doc-1' }))
    })

    it('T-U-057 without a time it shows the player as it is; a paused player is not touched', async () => {
      const seen = host({
        'cate.media.open': { panelId: 'doc-1', created: false, state: { time: 2, timeLabel: '0:02', duration: 6, playing: true } },
        'cate.show': { ok: true, panelShown: true, targetShown: true },
      })
      expect(await dispatchCateInvoke(firstParty(), 'cate.show', { kind: 'file', id: 'rec/colors.mp4' })).toMatchObject({ ok: true, targetShown: true, time: 2 })
      expect(seen.map(call => call.method)).toEqual(['cate.media.open', 'cate.show'])
      expect(seen[0].args).toEqual({ path: 'rec/colors.mp4', creatorActorId: 'human:test' })
    })

    it('T-U-057 a time the player did not reach, or one past the end, is reported', async () => {
      host({
        'cate.media.open': { panelId: 'doc-1', created: false, state: { time: 0, timeLabel: '0:00', duration: 6, playing: false } },
        'cate.show': { ok: true, panelShown: true, targetShown: true },
      })
      expect(await dispatchCateInvoke(firstParty(), 'cate.show', { kind: 'file', id: 'rec/colors.mp4', at: 4 }))
        .toMatchObject({ ok: true, panelShown: true, targetShown: false, note: 'The player did not reach the requested time.' })
      host({
        'cate.media.open': { panelId: 'doc-1', created: false, clamped: true, state: { time: 6, timeLabel: '0:06', duration: 6, playing: false } },
        'cate.show': { ok: true, panelShown: true, targetShown: true },
      })
      expect(await dispatchCateInvoke(firstParty(), 'cate.show', { kind: 'file', id: 'rec/colors.mp4', at: '9:00' }))
        .toMatchObject({ ok: true, targetShown: true, clamped: true, time: 6 })
    })

    it('T-U-057 a player error is returned as it is', async () => {
      host({ 'cate.media.open': { error: 'not-media' } })
      expect(await dispatchCateInvoke(firstParty(), 'cate.show', { kind: 'file', id: 'rec/colors.mp4', at: 1 })).toEqual({ error: 'not-media' })
    })

    it.each([
      [{ kind: 'file', id: 'notes.md', at: '0:04' }],
      [{ kind: 'file', id: 'report.pdf', at: 3 }],
      [{ kind: 'panel', id: 'doc-1', at: 3 }],
      [{ kind: 'file', id: 'rec/colors.mp4', at: 'soon' }],
      [{ kind: 'file', id: 'rec/colors.mp4', at: -1 }],
      [{ kind: 'file', id: 'rec/colors.mp4', line: 4 }],
    ])('T-U-057 %j is refused before anything is forwarded', async (args) => {
      const seen = host({})
      expect(await dispatchCateInvoke(firstParty(), 'cate.show', args)).toMatchObject({ ok: false, code: 'bad-args' })
      expect(seen).toEqual([])
    })
  })
})

// PPTX Presentations Test Plan §4.2.1, §4.3.2, §4.4.2 (REQ-004, REQ-014, REQ-016).
describe('dispatchCateInvoke — PPTX Presentations', () => {
  const firstParty = (): InvokeScope => ({
    extensionId: 'cate.terminal', workspaceId: WS, panelId: '', forward: vi.fn(),
    caller: 'first-party', grantedScopes: [...GRANTED_SCOPES],
    actorId: 'human:test', checkPanelClaim: () => null,
  })
  const host = (answers: Record<string, unknown>, panels: Array<Record<string, unknown>> = []) => {
    registerExtensionHandlers()
    const seen: Array<{ method: string; args: Record<string, unknown> }> = []
    const send = vi.fn((_channel: string, payload: { requestId: string; method: string; args: Record<string, unknown> }) => {
      seen.push(payload)
      const answer = answers[payload.method]
      const result = typeof answer === 'function' ? answer(payload.args) : answer
      ipcListeners.get('cate:hostActionReply')?.({}, { requestId: payload.requestId, ok: true, result })
    })
    const win = { id: 9, isDestroyed: () => false, webContents: { id: 9, send } }
    activeWindow.value = win
    windowsById.set(9, win)
    windowPanelList.value = panels as typeof windowPanelList.value
    return seen
  }

  it('T-U-017 reading decks needs pptx; writing a deck or PDF needs pptx.write', () => {
    expect(requiredScopeFor('cate.pptx.outline')).toBe('pptx')
    expect(requiredScopeFor('cate.pptx.render')).toBe('pptx')
    expect(requiredScopeFor('cate.pptx.run')).toBe('pptx.write')
    expect(requiredScopeFor('cate.pptx.pdf')).toBe('pptx.write')
  })

  it('T-U-018 every first-party agent has both deck scopes, with no permission row', () => {
    expect(GRANTED_SCOPES).toEqual(expect.arrayContaining(['pptx', 'pptx.write']))
    for (const verb of ['outline', 'run', 'render', 'pdf']) expect(cliPermissionForMethod(`cate.pptx.${verb}`)).toBeUndefined()
  })

  it('T-U-017 an unknown cate.pptx.* method gets the standard unknown-method error, and reaches no window', async () => {
    const seen = host({})
    expect(await dispatchCateInvoke(firstParty(), 'cate.pptx.delete', { path: 'a.pptx' })).toEqual({ error: 'unsupported', method: 'cate.pptx.delete' })
    expect(seen).toEqual([])
  })

  it('T-U-071 cate.show on a deck is refused with pptx/use-pdf before anything is opened', async () => {
    const seen = host({})
    for (const id of ['deck.pptx', 'Brand/Template.POTX', 'old.ppt']) {
      expect(await dispatchCateInvoke(firstParty(), 'cate.show', { kind: 'file', id })).toMatchObject({ ok: false, code: 'pptx/use-pdf' })
    }
    expect(seen).toEqual([])
  })

  it('T-U-073 cate.document.reload needs editor.read and goes to the window showing the file', async () => {
    expect(requiredScopeFor('cate.document.reload')).toBe('editor.read')
    const seen = host({ 'cate.document.reload': (args: { panelIds: string[] }) => ({ reloaded: args.panelIds.length }) }, [
      { panelId: 'doc-1', type: 'document', workspaceId: WS, ownerWindowId: 9, filePath: '/ws/report.pdf' },
      { panelId: 'doc-2', type: 'document', workspaceId: WS, ownerWindowId: 9, filePath: '/ws/other.pdf' },
    ])
    expect(await dispatchCateInvoke(firstParty(), 'cate.document.reload', { path: '/ws/report.pdf', page: 2 })).toEqual({ reloaded: 1 })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'cate.document.reload', args: { panelIds: ['doc-1'], page: 2 } })
    expect(await dispatchCateInvoke(firstParty(), 'cate.document.reload', { path: '/ws/nothing-open.pdf' })).toEqual({ reloaded: 0 })
    expect(seen).toHaveLength(2)
    expect(seen[1]).toMatchObject({ method: 'cate.document.reload', args: { panelIds: [], path: '/ws/nothing-open.pdf' } })
  })

  it('T-U-073 in a remote workspace a PDF the user opened (reported by bare path) is found by its locator', async () => {
    const seen = host({ 'cate.document.reload': { reloaded: 1 } }, [
      { panelId: 'doc-1', type: 'document', workspaceId: WS, ownerWindowId: 9, filePath: '/home/me/ws/report.pdf' },
    ])
    expect(await dispatchCateInvoke(firstParty(), 'cate.document.reload', { path: 'cooperate-runtime://srv_1/home/me/ws/report.pdf' })).toEqual({ reloaded: 1 })
    expect(seen[0]).toMatchObject({ args: { panelIds: ['doc-1'] } })
  })
})

// Runs last in the file: it loads the handlers again with the pseudo-locale on
// (vi.resetModules), after which modules other tests import dynamically are new
// instances.
describe('CLI messages stay English under the pseudo-locale (CoOperate Rename REQ-016)', () => {
  const actor: Actor = { id: 'agent:asker', displayName: 'Researcher', kind: 'agent', color: '#123456', createdAt: '2026-09-13' }
  const askScope = (): InvokeScope => ({ ...scope(), panelId: 'terminal-asker', caller: 'terminal', actorSessionKey: 'asker-session', grantedScopes: ['coding-agent', 'ui'] })
  const args = { questions: [{ text: 'Which source?' }], reason: 'disambiguate-input' }
  const saved = { ...settings }
  afterEach(() => { Object.assign(settings, saved) })
  it('T-U-20.1.32 under the pseudo-locale askNeedsIdentity and permissionDenied come back in English from the CLI resources, while UI text is pseudo-localized', async () => {
    const english = {
      askNeedsIdentity: `${BRAND.pinned.cliCommand} ask needs an agent identity. Run inside a ${BRAND.name} terminal with agent hooks, or see \`${BRAND.pinned.cliCommand} agent whoami\`.`,
      permissionDenied: cliPermissionDenied(cliPermissionCellByKey('cliAgentControlEnabled')),
    }
    expect(english.permissionDenied).toBe(cliText('app.permissionDenied', { code: cliPermissionCellByKey('cliAgentControlEnabled').code, surface: 'Agents', access: 'Control' }))
    vi.stubEnv('CATE_I18N_PSEUDO', '1')
    vi.resetModules()
    try {
      const pseudoUi = await import('../../shared/i18n')
      const pseudoHandlers = await import('./extensionHostHandlers')
      expect(pseudoUi.t('main:quit.confirm')).toBe(`⟦Quit ${BRAND.name}?⟧`)
      actorStore.actorForSession.mockReturnValue(undefined)
      expect(await pseudoHandlers.dispatchCateInvoke(askScope(), 'cate.ask.create', args)).toEqual({ ok: false, code: 'no-actor', message: english.askNeedsIdentity })
      expect(await pseudoHandlers.dispatchCateInvoke(askScope(), 'cate.notify', { message: 'x' })).toEqual({ ok: false, code: 'no-actor', message: english.askNeedsIdentity })
      actorStore.actorForSession.mockReturnValue(actor)
      settings.cliAgentControlEnabled = false
      const denied = await pseudoHandlers.dispatchCateInvoke(askScope(), 'cate.ask.create', args) as { error: string }
      expect(denied.error).toBe(english.permissionDenied)
      expect(denied.error).not.toContain(pseudoUi.PSEUDO_OPEN)
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })
})

// Panel Links (panel-links §4.1)
describe('dispatchCateInvoke — cate.links.open (a link the user clicked in a panel)', () => {
  const SHOT = 'shot_0a1b2c3d4e5f'
  beforeEach(() => { extensionDataCalls.length = 0; extensionAnswer.next = undefined })
  const shown = (panelId = 'opened-1') => vi.fn<InvokeScope['forward']>(async () => ({ ok: true, panelId }))

  it('T-I-25.1.22 routes only a panel click to the originating workspace', async () => {
    const forward = shown()
    const panel = scope(forward)
    await dispatchCateInvoke(panel, 'cate.links.open', { href: 'cooperate:chat/abc/msg' })
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: panel.workspaceId, method: 'cate.links.open', args: { href: 'cooperate:chat/abc/msg' } }))
  })

  it('T-U-007 an enabled extension panel needs no declared scope', async () => {
    expect(requiredScopeFor('cate.links.open')).toBeNull()
    state.scopes = []
    expect(await dispatchCateInvoke(scope(shown()), 'cate.links.open', { href: 'https://acme.com' })).toEqual({ ok: true, panelId: 'opened-1' })
  })

  it('T-U-008 a terminal, the CLI, the in-app agent and a call with no panel are refused, and nothing opens', async () => {
    const forward = vi.fn<InvokeScope['forward']>()
    for (const caller of ['terminal', 'first-party', 'cate-agent'] as const) {
      for (const href of ['https://acme.com', 'docs/a.md', 'cooperate:item/itm_9/note_1', 'cooperate:board/brd_1']) {
        expect(await dispatchCateInvoke({ ...scope(forward), caller }, 'cate.links.open', { href }), `${caller} ${href}`)
          .toEqual({ ok: false, code: 'panel-only' })
      }
    }
    expect(await dispatchCateInvoke({ ...scope(forward), panelId: undefined }, 'cate.links.open', { href: 'https://acme.com' }))
      .toEqual({ ok: false, code: 'panel-only' })
    expect(forward).not.toHaveBeenCalled()
    expect(extensionDataCalls).toEqual([])
  })

  it('T-U-009 a turned-off extension is refused by the usual gate', async () => {
    state.enabled = false
    const forward = vi.fn<InvokeScope['forward']>()
    expect(await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'https://acme.com' })).toEqual({ error: 'not-enabled', method: 'cate.links.open' })
    expect(forward).not.toHaveBeenCalled()
  })

  it('T-U-010 a panel rendered for a screenshot opens nothing', async () => {
    const forward = vi.fn<InvokeScope['forward']>()
    for (const href of ['https://acme.com', 'docs/a.md', 'cooperate:item/itm_9/note_1', 'cooperate:map/map_1']) {
      expect(await dispatchCateInvoke({ ...scope(forward), panelId: SHOT }, 'cate.links.open', { href })).toEqual({ ok: false, code: 'no-user-action' })
    }
    expect(forward).not.toHaveBeenCalled()
    expect(extensionDataCalls).toEqual([])
  })

  it('T-U-011 a web link and a path go to the panel\'s window as written; ~ is left for the window', async () => {
    const forward = shown()
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: ' https://acme.com/pricing ' })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: '~/Desktop/brief.pdf' })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: '/docs/spec.md#L4' })
    expect(forward.mock.calls.map(([payload]) => [payload.method, payload.args, payload.panelId, payload.workspaceId, payload.extensionId])).toEqual([
      ['cate.links.open', { href: 'https://acme.com/pricing' }, PANEL, WS, EXT],
      ['cate.links.open', { href: '~/Desktop/brief.pdf' }, PANEL, WS, EXT],
      ['cate.links.open', { href: '/docs/spec.md#L4' }, PANEL, WS, EXT],
    ])
  })

  it('T-U-027 a clicked path tells main its window may allow one file outside the workspace; nothing else does', async () => {
    clickedFiles.notePanelLinkClick.mockClear()
    const order: string[] = []
    clickedFiles.notePanelLinkClick.mockImplementation(() => { order.push('noted') })
    const forward = vi.fn<InvokeScope['forward']>(async () => { order.push('forwarded'); return { ok: true } })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: '/Volumes/Sites/ideas/theme.md' })
    expect(clickedFiles.notePanelLinkClick.mock.calls).toEqual([[WS]])
    expect(order).toEqual(['noted', 'forwarded'])
    clickedFiles.notePanelLinkClick.mockClear()
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'https://acme.com' })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:board/brd_1/crd_2' })
    await dispatchCateInvoke({ ...scope(forward), panelId: SHOT }, 'cate.links.open', { href: '/Volumes/Sites/a.md' })
    await dispatchCateInvoke({ ...scope(forward), caller: 'terminal' }, 'cate.links.open', { href: '/Volumes/Sites/a.md' })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'javascript:alert(1)' })
    expect(clickedFiles.notePanelLinkClick).not.toHaveBeenCalled()
  })

  it('T-U-012 a board card, map node or artifact is shown through the window\'s cate.show', async () => {
    const forward = vi.fn<InvokeScope['forward']>(async () => ({ ok: true, panelId: 'board-panel', panelShown: true, targetShown: true }))
    expect(await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:board/brd_1/crd_2' })).toEqual({ ok: true, panelId: 'board-panel' })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:map/map_1' })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:artifact/art_3' })
    expect(forward.mock.calls.map(([payload]) => [payload.method, payload.args])).toEqual([
      ['cate.show', { kind: 'board', id: 'brd_1', itemId: 'crd_2' }],
      ['cate.show', { kind: 'map', id: 'map_1' }],
      ['cate.show', { kind: 'artifact', id: 'art_3' }],
    ])
  })

  it('T-U-012 an extension record opens that item as the panel itself would, brought into view', async () => {
    const forward = vi.fn<InvokeScope['forward']>()
    extensionAnswer.next = () => ({ panelId: 'notes-panel', item: { id: 'itm_9', name: 'Notes' }, record: 'note_1', focused: true, recordShown: true })
    expect(await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:item/itm_9/note_1' })).toEqual({ ok: true, panelId: 'notes-panel' })
    await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:item/itm_9' })
    expect(forward).not.toHaveBeenCalled()
    expect(extensionDataCalls).toEqual([
      { kind: 'extension', command: 'open', host: { workspaceId: WS, caller: 'extension', extensionId: EXT, panelId: PANEL }, args: { target: 'itm_9', record: 'note_1', show: true } },
      { kind: 'extension', command: 'open', host: { workspaceId: WS, caller: 'extension', extensionId: EXT, panelId: PANEL }, args: { target: 'itm_9', show: true } },
    ])
  })

  it('T-I-23.2.46 (REQ-030, mirroring step 5) in a joined workspace an extension record is the server\'s: resolved there, opened here; this computer\'s data is never asked', async () => {
    const forward = vi.fn<InvokeScope['forward']>()
    joinedLinks.asked = []
    joinedLinks.answer = { panelId: 'notes-panel', item: { id: 'itm_9', name: 'Notes' }, record: 'note_1', focused: true, alreadyOpen: false }
    try {
      expect(await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:item/itm_9/note_1' })).toEqual({ ok: true, panelId: 'notes-panel' })
      expect(joinedLinks.asked).toEqual([[{ workspaceId: WS, extensionId: EXT, panelId: PANEL }, 'itm_9', 'note_1']])
      expect(extensionDataCalls).toEqual([])
      // The server's refusal reaches the panel in the links' one shape.
      joinedLinks.answer = { ok: false, code: 'no-such-item', message: 'gone' }
      expect(await dispatchCateInvoke(scope(forward), 'cate.links.open', { href: 'cooperate:item/itm_8' })).toEqual({ ok: false, code: 'not-found', message: 'gone' })
      expect(forward).not.toHaveBeenCalled()
    } finally { joinedLinks.answer = undefined }
  })

  it('T-U-013 a missing card, node, artifact, item or record answers not-found, in one shape', async () => {
    const answer = (reply: unknown) => vi.fn<InvokeScope['forward']>(async () => reply as never)
    expect(await dispatchCateInvoke(scope(answer({ error: 'target-not-found' })), 'cate.links.open', { href: 'cooperate:board/brd_1/crd_gone' }))
      .toEqual({ ok: false, code: 'not-found' })
    expect(await dispatchCateInvoke(scope(answer({ ok: false, code: 'not-found' })), 'cate.links.open', { href: 'docs/gone.md' }))
      .toEqual({ ok: false, code: 'not-found' })
    for (const code of ['no-such-item', 'no-such-record', 'no-such-extension']) {
      extensionAnswer.next = () => ({ ok: false, code, message: 'No record note_9 in Notes (itm_9)' })
      expect(await dispatchCateInvoke(scope(), 'cate.links.open', { href: 'cooperate:item/itm_9/note_9' }), code)
        .toEqual({ ok: false, code: 'not-found', message: 'No record note_9 in Notes (itm_9)' })
    }
  })

  it('T-U-013 the window\'s own answers and failures reach the panel as a refusal, never as an error', async () => {
    const answer = (reply: unknown) => vi.fn<InvokeScope['forward']>(async () => reply as never)
    // The window's own refusal codes pass through.
    expect(await dispatchCateInvoke(scope(answer({ ok: false, code: 'no-workspace' })), 'cate.links.open', { href: 'a.md' })).toEqual({ ok: false, code: 'no-workspace' })
    // Its `{ error }` forms: a timeout, no window, a failed handler.
    for (const reply of [{ error: 'timeout', method: 'cate.links.open' }, { error: 'no-owner' }, { error: 'forward-failed' }, { error: 'panel-not-in-window' }]) {
      expect(await dispatchCateInvoke(scope(answer(reply)), 'cate.links.open', { href: 'https://acme.com' }), reply.error).toEqual({ ok: false, code: 'not-opened' })
    }
    // A show that could not bring its panel into view.
    expect(await dispatchCateInvoke(scope(answer({ ok: false, panelShown: false })), 'cate.links.open', { href: 'cooperate:map/map_1' })).toEqual({ ok: false, code: 'not-opened' })
    // An item that works only in local workspaces says why.
    extensionAnswer.next = () => ({ ok: false, code: 'not-local', message: 'Sticky Board works only in local workspaces.' })
    expect(await dispatchCateInvoke(scope(), 'cate.links.open', { href: 'cooperate:item/itm_9' }))
      .toEqual({ ok: false, code: 'not-opened', message: 'Sticky Board works only in local workspaces.' })
    // Something that throws on the way.
    const broken = vi.fn<InvokeScope['forward']>(async () => { throw new Error('window went away') })
    expect(await dispatchCateInvoke(scope(broken), 'cate.links.open', { href: 'https://acme.com' })).toEqual({ ok: false, code: 'not-opened', message: 'window went away' })
    extensionAnswer.next = () => { throw new Error('registry unreadable') }
    expect(await dispatchCateInvoke(scope(), 'cate.links.open', { href: 'cooperate:item/itm_9' })).toEqual({ ok: false, code: 'not-opened', message: 'registry unreadable' })
  })

  it('T-U-014 a link it cannot open is refused without sending anything', async () => {
    const forward = vi.fn<InvokeScope['forward']>()
    for (const href of ['javascript:alert(1)', 'file:///etc/hosts', 'mailto:a@b.c', '#top', 'cooperate:terminal/t1', 'cooperate:board/a b', '', undefined, 42]) {
      expect(await dispatchCateInvoke(scope(forward), 'cate.links.open', { href }), String(href)).toEqual({ ok: false, code: 'bad-link' })
    }
    for (const args of [undefined, null, 'https://acme.com', ['https://acme.com']]) {
      expect(await dispatchCateInvoke(scope(forward), 'cate.links.open', args), String(args)).toEqual({ ok: false, code: 'bad-link' })
    }
    expect(forward).not.toHaveBeenCalled()
    expect(extensionDataCalls).toEqual([])
  })
})

describe('REQ-030 a joined server\'s extension panel never reaches this computer\'s list or programs (build step 2)', () => {
  const handler = async (channel: string) => {
    const { ipcMain } = await import('electron')
    return vi.mocked(ipcMain.handle).mock.calls.findLast(([name]) => name === channel)![1] as (...args: unknown[]) => Promise<unknown>
  }
  const sender = { id: 41, once: vi.fn(), isDestroyed: () => false, getURL: () => 'http://127.0.0.1:5000/ext/laptop-token/?panelId=p1' }
  const ARGS = { extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1' }

  beforeEach(async () => {
    const { ipcMain } = await import('electron')
    vi.mocked(ipcMain.handle).mockClear()
    registerExtensionHandlers()
    const { extensionManager } = await import('./ExtensionManager')
    vi.mocked(extensionManager.refresh).mockClear()
    proxy.getProxyUrlFor.mockReset()
    for (const fn of Object.values(serverManager)) fn.mockClear()
    for (const fn of Object.values(joinedExtensions)) fn.mockClear()
  })
  afterEach(() => {
    joinedExtensions.openJoinedPanel.mockImplementation(async () => undefined)
    joinedExtensions.closeJoinedPanel.mockImplementation(() => false)
    joinedExtensions.restartJoinedExtension.mockImplementation(async () => undefined)
    proxy.guestOnJoinedRoute.mockImplementation(() => false)
  })

  it('T-U-23.2.36 the proxy address of a joined panel is the server\'s answer; this computer\'s list isn\'t refreshed or read', async () => {
    joinedExtensions.openJoinedPanel.mockResolvedValue({ url: 'http://127.0.0.1:5000/ext/t/', preloadPath: '/p.js' })
    const answer = await (await handler('extension:proxyUrl'))({ sender }, ARGS)
    expect(answer).toEqual({ url: 'http://127.0.0.1:5000/ext/t/', preloadPath: '/p.js' })
    expect(joinedExtensions.openJoinedPanel).toHaveBeenCalledWith({ ...ARGS, ownerId: 41, whenJoined: expect.any(Function) })
    // The open carries the panel's mount, so only that mount's close lets the joined panel go (GAP-068).
    await (await handler('extension:proxyUrl'))({ sender }, { ...ARGS, mountId: 'mount-a' })
    expect(joinedExtensions.openJoinedPanel).toHaveBeenLastCalledWith({ ...ARGS, ownerId: 41, mountId: 'mount-a', whenJoined: expect.any(Function) })
    const { extensionManager } = await import('./ExtensionManager')
    expect(extensionManager.refresh).not.toHaveBeenCalled()
    expect(proxy.getProxyUrlFor).not.toHaveBeenCalled()
    expect(serverManager.disposeForWebContents).not.toHaveBeenCalled()
  })

  it('T-I-23.2.47 any other workspace takes today\'s path', async () => {
    proxy.getProxyUrlFor.mockResolvedValue({ url: 'http://127.0.0.1:5000/ext/own/', preloadPath: '/p.js' })
    await (await handler('extension:proxyUrl'))({ sender }, { ...ARGS, mountId: 'mount-a' })
    expect(proxy.getProxyUrlFor).toHaveBeenCalledWith({ ...ARGS, sender, mountId: 'mount-a', order: expect.any(Number), closed: expect.any(Function) })
    expect(await (await handler('extension:serverRestart'))({}, ARGS)).toEqual({ ok: true })
    expect(serverManager.restart).toHaveBeenCalledWith('notes', 'ws-joined')
    // The close lets go of the sender's own hold, for its mount only (GAP-062).
    ipcListeners.get('extension:panelClosed')!({ sender }, { ...ARGS, mountId: 'mount-a' })
    expect(serverManager.leavePanel).toHaveBeenCalledWith('notes', 'ws-joined', 'p1', sender, 'mount-a')
  })

  it('T-U-23.2.33 each open carries its send order and whether its mount has closed since, decided where the hold is taken; the open itself lets no hold go (GAP-070)', async () => {
    const open = await handler('extension:proxyUrl')
    const close = ipcListeners.get('extension:panelClosed')!
    const answers: Array<(value: unknown) => void> = []
    proxy.getProxyUrlFor.mockImplementation(() => new Promise(resolve => { answers.push(resolve) }))
    const ADDRESS = { url: 'http://127.0.0.1:5000/ext/own/', preloadPath: '/p.js' }
    const sent = (n: number) => proxy.getProxyUrlFor.mock.calls[n][0] as { mountId: string; order: number; closed: () => boolean }

    // Mount A opens and closes; mount B opens; A's open is answered last (the waits reordered them).
    const openA = open({ sender }, { ...ARGS, mountId: 'mount-a' })
    close({ sender }, { ...ARGS, mountId: 'mount-a' })
    const openB = open({ sender }, { ...ARGS, mountId: 'mount-b' })
    await vi.waitFor(() => expect(proxy.getProxyUrlFor).toHaveBeenCalledTimes(2))
    const a = proxy.getProxyUrlFor.mock.calls.findIndex(call => (call[0] as { mountId: string }).mountId === 'mount-a')
    const b = 1 - a
    expect(sent(a).closed()).toBe(true)
    expect(sent(b).closed()).toBe(false)
    expect(sent(a).order).toBeLessThan(sent(b).order)
    answers[b](ADDRESS)
    answers[a](null)
    await Promise.all([openA, openB])
    // Only the close's own leave (A's mount): the open never drops a hold after it lands.
    expect(serverManager.leavePanel).toHaveBeenCalledTimes(1)
    expect(serverManager.leavePanel).toHaveBeenCalledWith('notes', 'ws-joined', 'p1', sender, 'mount-a')

    // Every open of a mount still waiting is closed by its close (a Reload's open of the same
    // mount too); another mount's close, or another window's, closes none of them.
    serverManager.leavePanel.mockClear()
    answers.length = 0
    proxy.getProxyUrlFor.mockClear()
    const first = open({ sender }, { ...ARGS, mountId: 'mount-c' })
    const again = open({ sender }, { ...ARGS, mountId: 'mount-c' })
    await vi.waitFor(() => expect(proxy.getProxyUrlFor).toHaveBeenCalledTimes(2))
    close({ sender }, { ...ARGS, mountId: 'mount-d' })
    close({ sender: { ...sender, id: 42 } }, { ...ARGS, mountId: 'mount-c' })
    expect([sent(0).closed(), sent(1).closed()]).toEqual([false, false])
    close({ sender }, { ...ARGS, mountId: 'mount-c' })
    expect([sent(0).closed(), sent(1).closed()]).toEqual([true, true])
    for (const answer of answers) answer(ADDRESS)
    await Promise.all([first, again])
    expect(serverManager.leavePanel).toHaveBeenCalledTimes(3)

    // The mount shown again after its close (open, close, open of mount E): the close marks only
    // the open already waiting; the newer open is not closed, and is later in order, so it holds.
    answers.length = 0
    proxy.getProxyUrlFor.mockClear()
    const before = open({ sender }, { ...ARGS, mountId: 'mount-e' })
    close({ sender }, { ...ARGS, mountId: 'mount-e' })
    const shownAgain = open({ sender }, { ...ARGS, mountId: 'mount-e' })
    await vi.waitFor(() => expect(proxy.getProxyUrlFor).toHaveBeenCalledTimes(2))
    const [older, newer] = [sent(0), sent(1)].sort((x, y) => x.order - y.order)
    expect(older.closed()).toBe(true)
    expect(newer.closed()).toBe(false)
    for (const answer of answers) answer(ADDRESS)
    await Promise.all([before, shownAgain])
  })

  it('T-U-23.2.33 a window gone while its panel\'s open waits counts as closed, so no hold is taken; one already gone when its open is heard is cleaned up at once (GAP-073)', async () => {
    const open = await handler('extension:proxyUrl')
    const ADDRESS = { url: 'http://127.0.0.1:5000/ext/own/', preloadPath: '/p.js' }
    let answer: (value: unknown) => void = () => {}
    proxy.getProxyUrlFor.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    const sent = () => proxy.getProxyUrlFor.mock.calls[0][0] as { closed: () => boolean }
    let destroyed = false
    const going = { id: 43, once: vi.fn(), isDestroyed: () => destroyed, getURL: sender.getURL }
    // With a mount and without one: the check is the open's either way.
    for (const extra of [{ mountId: 'mount-a' }, {}]) {
      destroyed = false
      proxy.getProxyUrlFor.mockClear()
      const opening = open({ sender: going }, { ...ARGS, ...extra })
      await vi.waitFor(() => expect(proxy.getProxyUrlFor).toHaveBeenCalledTimes(1))
      expect(sent().closed()).toBe(false)
      destroyed = true
      expect(sent().closed()).toBe(true)
      answer(null)
      await opening
    }
    // Already gone when its open is heard: 'destroyed' won't fire again, so the window's panels are
    // let go at once, here and on a joined server.
    serverManager.disposeForWebContents.mockClear()
    const gone = { id: 44, once: vi.fn(), isDestroyed: () => true, getURL: sender.getURL }
    proxy.getProxyUrlFor.mockResolvedValue(ADDRESS)
    await open({ sender: gone }, { ...ARGS, mountId: 'mount-b' })
    expect(serverManager.disposeForWebContents).toHaveBeenCalledWith(44)
    expect(gone.once).not.toHaveBeenCalled()
    joinedExtensions.openJoinedPanel.mockImplementation(async (...called: unknown[]) => {
      (called[0] as { whenJoined?: () => void }).whenJoined?.()
      return { url: 'http://127.0.0.1:5000/ext/t/', preloadPath: '/p.js' }
    })
    await open({ sender: gone }, { ...ARGS, mountId: 'mount-c' })
    expect(joinedExtensions.closeJoinedPanelsOf).toHaveBeenCalledWith(44)
  })

  it('an ordinary route of a joined workspace whose server\'s hello isn\'t here (or that serves its own) gets no call or subscription answered here', async () => {
    proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
    proxy.guestOnJoinedRoute.mockReturnValue(false)
    storageListeners.clear()
    storageAsked.length = 0
    const invoke = await handler('cate:invoke')
    const host = { send: vi.fn(), isDestroyed: () => false }
    const wc = { ...sender, send: vi.fn(), isDestroyed: () => false }
    try {
      for (const path of ['unreachable', 'served'] as const) {
        extensionsPath.of.mockReturnValue(path)
        expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.storage.set', args: { key: 'k', value: 1 } }), path).toEqual({ error: 'unavailable', method: 'cate.storage.set' })
        expect(await (await handler('cate:subscribe'))({ sender: wc }, { ...ARGS, topic: 'storage.change' }), path).toEqual({ error: 'unavailable' })
      }
      expect(extensionsPath.of).toHaveBeenCalledWith('ws-joined')
      expect(kv.has('k')).toBe(false)
      expect(storageAsked).toEqual([])
      expect(storageListeners.size).toBe(0)
      expect(joinedExtensions.invokeOnServer).not.toHaveBeenCalled()
      // Today's path still answers once the hello says it is an older server.
      extensionsPath.of.mockReturnValue('own')
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.storage.set', args: { key: 'k', value: 1 } })).toEqual({ ok: true })
    } finally {
      extensionsPath.of.mockReturnValue('own')
      kv.clear()
    }
  })

  it('close and restart of a joined panel go to the server, never this computer\'s ExtensionServerManager', async () => {
    joinedExtensions.closeJoinedPanel.mockReturnValue(true)
    joinedExtensions.restartJoinedExtension.mockResolvedValue({ ok: false, error: 'still broken' })
    // The close names its window and mount (GAP-068): the joined record lets go for that mount only.
    ipcListeners.get('extension:panelClosed')!({ sender }, { ...ARGS, mountId: 'mount-a' })
    expect(joinedExtensions.closeJoinedPanel).toHaveBeenCalledWith({ ...ARGS, ownerId: 41, mountId: 'mount-a' })
    expect(await (await handler('extension:serverRestart'))({}, ARGS)).toEqual({ ok: false, error: 'still broken' })
    expect(serverManager.leavePanel).not.toHaveBeenCalled()
    expect(serverManager.restart).not.toHaveBeenCalled()
  })

  const guest = (host: { send: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }) => ({ ...sender, hostWebContents: host })

  it('T-I-23.2.45 a joined guest\'s call goes to the server with its route\'s identity; this computer\'s list never answers it', async () => {
    proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
    proxy.guestOnJoinedRoute.mockReturnValue(true)
    state.enabled = false // this computer doesn't have it: today's path would answer not-enabled
    joinedExtensions.invokeOnServer.mockResolvedValue({ ok: true })
    const invoke = await handler('cate:invoke')
    const host = { send: vi.fn(), isDestroyed: () => false }
    try {
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.storage.set', args: { key: 'k', value: 1 } })).toEqual({ ok: true })
      expect(joinedExtensions.invokeOnServer).toHaveBeenCalledWith({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', method: 'cate.storage.set', args: { key: 'k', value: 1 } })
      expect(kv.has('k')).toBe(false)
    } finally { state.enabled = true }
  })

  it('a joined page\'s calls count toward what its own window waits for, and one the server gave no answer to is told apart from a refusal', async () => {
    proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
    proxy.guestOnJoinedRoute.mockReturnValue(true)
    const progress = await handler('extension:loadProgress')
    const invoke = await handler('cate:invoke')
    const host = { send: vi.fn(), isDestroyed: () => false }
    const call = () => invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.storage.get', args: { key: 'k' } })
    joinedExtensions.invokeOnServer.mockResolvedValueOnce({ error: 'scope-denied' })
    await call()
    expect(await progress({}, { pageId: sender.id })).toMatchObject({ reading: true, callsOpen: 0, callsFailed: 0 })
    joinedExtensions.invokeOnServer.mockResolvedValueOnce({ error: 'unavailable' })
    await call()
    expect(await progress({}, { pageId: sender.id })).toMatchObject({ callsFailed: 1 })
    expect(await progress({}, { pageId: 9_999 })).toBeNull()
    expect(await progress({}, { pageId: 'x' })).toBeNull()
  })

  it('T-I-23.2.45 a joined guest\'s subscription goes to the server with the guest; this computer\'s list never follows it', async () => {
    proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
    proxy.guestOnJoinedRoute.mockReturnValue(true)
    state.enabled = false // this computer doesn't have it
    storageListeners.clear()
    storageAsked.length = 0
    try {
      joinedExtensions.subscribeOnServer.mockResolvedValue({ ok: true })
      const wc = { ...sender, send: vi.fn(), isDestroyed: () => false }
      expect(await (await handler('cate:subscribe'))({ sender: wc }, { ...ARGS, topic: 'storage.change' })).toEqual({ ok: true })
      expect(joinedExtensions.subscribeOnServer).toHaveBeenCalledWith({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', topic: 'storage.change', wc })
      expect(storageAsked).toEqual([])
      expect(storageListeners.size).toBe(0)
      // A refusal is the server's.
      joinedExtensions.subscribeOnServer.mockResolvedValue({ error: 'identity-mismatch' })
      expect(await (await handler('cate:subscribe'))({ sender: wc }, { ...ARGS, topic: 'data.change' })).toEqual({ error: 'identity-mismatch' })
      // The theme is this computer's: allowed by the server, followed here.
      joinedExtensions.subscribeOnServer.mockResolvedValue({ answerHere: true })
      expect(await (await handler('cate:subscribe'))({ sender: wc }, { ...ARGS, topic: 'theme.change' })).toEqual({ ok: true })
      expect(sendToPanels('theme.change', { id: 'x' }, panel => panel.panelId === 'p1' && panel.workspaceId === 'ws-joined')).toBe(1)
      // ...and only that topic.
      expect(await (await handler('cate:subscribe'))({ sender: wc }, { ...ARGS, topic: 'storage.change' })).toEqual({ error: 'unsupported', topic: 'storage.change' })
      // Unsubscribing tells the joined side too.
      await (await handler('cate:unsubscribe'))({ sender: wc }, { panelId: 'p1', topic: 'storage.change' })
      expect(joinedExtensions.unsubscribeJoinedGuest).toHaveBeenCalledWith(wc, 'p1', 'storage.change')
    } finally { state.enabled = true }
  })

  it('a method the server allows from the answer-here list is done here; one it refused or didn\'t allow is not', async () => {
    proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
    proxy.guestOnJoinedRoute.mockReturnValue(true)
    const invoke = await handler('cate:invoke')
    const host = { send: vi.fn(), isDestroyed: () => false }
    joinedExtensions.invokeOnServer.mockResolvedValue({ answerHere: true })
    expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.theme.get' })).toEqual({ id: 'dark-cold', type: 'dark', app: { 'editor-bg': '#111' }, terminal: { black: '#000' } })
    expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.panel.ready' })).toEqual({ ok: true })
    // A server that says "answer here" for a method off the list gets nothing done.
    expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.storage.set', args: { key: 'k', value: 1 } })).toEqual({ error: 'unsupported', method: 'cate.storage.set' })
    expect(kv.has('k')).toBe(false)
    joinedExtensions.invokeOnServer.mockResolvedValue({ error: 'scope-denied', method: 'cate.theme.get' })
    expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.theme.get' })).toEqual({ error: 'scope-denied', method: 'cate.theme.get' })
    expect(host.send).not.toHaveBeenCalled()
  })

  it('a link clicked in a joined panel opens on this screen under the link rules; a notification shows here, named as the server names it', async () => {
    proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
    proxy.guestOnJoinedRoute.mockReturnValue(true)
    state.enabled = false // this computer doesn't have it
    joinedExtensions.invokeOnServer.mockResolvedValue({ answerHere: true })
    const forwarded: Array<Record<string, unknown>> = []
    const host = {
      id: 77, isDestroyed: () => false,
      send: vi.fn((channel: string, request: Record<string, unknown>) => {
        if (channel !== 'cate:hostAction') return
        forwarded.push(request)
        ipcListeners.get('cate:hostActionReply')!({}, { requestId: request.requestId, ok: true, result: { ok: true } })
      }),
    }
    const invoke = await handler('cate:invoke')
    try {
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.links.open', args: { href: 'https://example.test/page' } })).toEqual({ ok: true })
      expect(forwarded).toEqual([expect.objectContaining({ method: 'cate.links.open', workspaceId: 'ws-joined', panelId: 'p1', args: { href: 'https://example.test/page' } })])
      // The same rules as on one computer: a link that isn't one is refused, nothing opens.
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.links.open', args: { href: 'javascript:alert(1)' } })).toEqual({ ok: false, code: 'bad-link' })
      expect(forwarded).toHaveLength(1)
      showOsNotification.mockClear()
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.ui.notify', args: { message: 'Saved' } })).toEqual({ ok: true })
      expect(showOsNotification).toHaveBeenCalledWith(expect.objectContaining({ title: 'Server Notes', body: 'Saved' }))
      // This computer's toggle.
      settings.notificationsEnabled = false
      showOsNotification.mockClear()
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.ui.notify', args: { message: 'Saved' } })).toEqual({ ok: true })
      expect(showOsNotification).not.toHaveBeenCalled()
      // A server that refused them: nothing done here.
      joinedExtensions.invokeOnServer.mockResolvedValue({ error: 'scope-denied', method: 'cate.ui.notify' })
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.ui.notify', args: { message: 'Saved' } })).toEqual({ error: 'scope-denied', method: 'cate.ui.notify' })
    } finally { state.enabled = true; settings.notificationsEnabled = true }
  })

  describe('T-I-23.2.45 consent the server needs is asked on this screen', () => {
    const asked = { needsConsent: 'agent', method: 'cate.agent.open' }
    beforeEach(() => {
      proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
      proxy.guestOnJoinedRoute.mockReturnValue(true)
      showMessageBox.mockClear()
      joinedExtensions.consentOnServer.mockResolvedValue(true)
    })
    afterEach(() => { showMessageBox.mockResolvedValue({ response: 0 }) })

    it('allowed: the shipped dialog names the server\'s extension, the answer is kept on the server, and the call is made again', async () => {
      joinedExtensions.invokeOnServer.mockResolvedValueOnce(asked).mockResolvedValueOnce({ sessionId: 'sess-9' })
      const host = { send: vi.fn(), isDestroyed: () => false }
      expect(await (await handler('cate:invoke'))({ sender: guest(host) }, { ...ARGS, method: 'cate.agent.open', args: {} })).toEqual({ sessionId: 'sess-9' })
      expect(showMessageBox).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(showMessageBox.mock.calls[0])).toContain('Server Notes')
      expect(joinedExtensions.consentOnServer).toHaveBeenCalledWith({ extensionId: 'notes', workspaceId: 'ws-joined', panelId: 'p1', method: 'cate.agent.open', args: {}, capability: 'agent', allow: true })
      expect(joinedExtensions.invokeOnServer).toHaveBeenCalledTimes(2)
    })

    it('denied: consent-denied, the denial goes to the server, nothing is retried; the next call asks again', async () => {
      showMessageBox.mockResolvedValue({ response: 1 })
      joinedExtensions.invokeOnServer.mockResolvedValue(asked)
      const host = { send: vi.fn(), isDestroyed: () => false }
      const invoke = await handler('cate:invoke')
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.agent.open', args: {} })).toEqual({ error: 'consent-denied', method: 'cate.agent.open' })
      expect(joinedExtensions.consentOnServer).toHaveBeenCalledWith(expect.objectContaining({ capability: 'agent', allow: false }))
      expect(joinedExtensions.invokeOnServer).toHaveBeenCalledTimes(1)
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.agent.open', args: {} })).toEqual({ error: 'consent-denied', method: 'cate.agent.open' })
      expect(showMessageBox).toHaveBeenCalledTimes(2)
    })

    it('asked again after a grant, or for a capability with no prompt: consent-denied, no dialog loop', async () => {
      joinedExtensions.invokeOnServer.mockResolvedValue(asked)
      const host = { send: vi.fn(), isDestroyed: () => false }
      const invoke = await handler('cate:invoke')
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.agent.open', args: {} })).toEqual({ error: 'consent-denied', method: 'cate.agent.open' })
      expect(showMessageBox).toHaveBeenCalledTimes(1)
      expect(joinedExtensions.invokeOnServer).toHaveBeenCalledTimes(2)
      joinedExtensions.invokeOnServer.mockResolvedValue({ needsConsent: 'secrets', method: 'cate.agent.open' })
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.agent.open', args: {} })).toEqual({ error: 'consent-denied', method: 'cate.agent.open' })
      expect(showMessageBox).toHaveBeenCalledTimes(1)
      // The server didn't take the answer: not retried.
      joinedExtensions.invokeOnServer.mockClear()
      joinedExtensions.invokeOnServer.mockResolvedValue(asked)
      joinedExtensions.consentOnServer.mockResolvedValue(false)
      expect(await invoke({ sender: guest(host) }, { ...ARGS, method: 'cate.agent.open', args: {} })).toEqual({ error: 'consent-denied', method: 'cate.agent.open' })
      expect(joinedExtensions.invokeOnServer).toHaveBeenCalledTimes(1)
    })
  })

  it('AC9 a change refused for not being in control nudges the guest\'s own window', async () => {
    proxy.identityForGuestUrl.mockReturnValue({ extensionId: 'notes', workspaceId: 'ws-joined' })
    proxy.guestOnJoinedRoute.mockReturnValue(true)
    const refusal = { ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Only the screen in control can change this.', method: 'cate.storage.set' }
    joinedExtensions.invokeOnServer.mockResolvedValue(refusal)
    const host = { send: vi.fn(), isDestroyed: () => false }
    expect(await (await handler('cate:invoke'))({ sender: guest(host) }, { ...ARGS, method: 'cate.storage.set', args: { key: 'k', value: 1 } })).toEqual(refusal)
    expect(host.send).toHaveBeenCalledWith('control:nudge', { workspaceId: 'ws-joined' })
    // An item's own control refusal (the data layer's, no `error`) passes through with no nudge.
    host.send.mockClear()
    const itemRefusal = { ok: false, code: 'not-in-control', message: 'Join the item first.' }
    joinedExtensions.invokeOnServer.mockResolvedValue(itemRefusal)
    expect(await (await handler('cate:invoke'))({ sender: guest(host) }, { ...ARGS, method: 'cate.data.run', args: {} })).toEqual(itemRefusal)
    expect(host.send).not.toHaveBeenCalled()
  })
})

describe('T-U-23.2.35 a joined screen\'s panel call, judged by the server\'s own list and manifest (invokeForScreen)', () => {
  const CALL = { extensionId: 'cate.kitchensink', workspaceId: 'ws-server', screenId: 'a', panelId: 'p1', answerHere: false }
  beforeEach(() => {
    kv.clear()
    storageAsked.length = 0
    showMessageBox.mockClear()
    state.enabled = true
    state.scopes = ['storage', 'editor', 'canvas', 'theme', 'ui', 'workspace.read', 'panel']
  })
  afterEach(() => {
    state.enabled = true
    state.scopes = ['storage', 'editor', 'canvas', 'theme', 'ui', 'workspace.read', 'panel']
  })

  it('T-I-23.2.45 cate.storage.set lands in the server\'s workspace storage', async () => {
    expect(await invokeForScreen({ ...CALL, method: 'cate.storage.set', args: { key: 'k', value: 7 } })).toEqual({ ok: true })
    expect(kv.get('k')).toBe(7)
    expect(storageAsked).toEqual([['cate.kitchensink', 'ws-server']])
  })

  it('an extension off the server\'s list is not-enabled; a scope its manifest here lacks is scope-denied; nothing is written', async () => {
    state.enabled = false
    expect(await invokeForScreen({ ...CALL, method: 'cate.storage.set', args: { key: 'k', value: 7 } })).toEqual({ error: 'not-enabled', method: 'cate.storage.set' })
    state.enabled = true
    state.scopes = ['theme']
    expect(await invokeForScreen({ ...CALL, method: 'cate.storage.set', args: { key: 'k', value: 7 } })).toEqual({ error: 'scope-denied', method: 'cate.storage.set' })
    expect(kv.size).toBe(0)
    expect(storageAsked).toEqual([])
  })

  it('an answer-here method is judged and not run here: allowed answers answerHere, a missing scope is refused', async () => {
    expect(await invokeForScreen({ ...CALL, method: 'cate.theme.get', args: {}, answerHere: true })).toEqual({ answerHere: true })
    state.scopes = ['storage']
    expect(await invokeForScreen({ ...CALL, method: 'cate.theme.get', args: {}, answerHere: true })).toEqual({ error: 'scope-denied', method: 'cate.theme.get' })
    state.enabled = false
    expect(await invokeForScreen({ ...CALL, method: 'cate.panel.ready', args: {}, answerHere: true })).toEqual({ error: 'not-enabled', method: 'cate.panel.ready' })
  })

  it('T-U-23.2.35 a consent-needing call answers needsConsent with no dialog here, and no window method acts on this app\'s window', async () => {
    state.scopes = ['agent', 'editor']
    activeWindow.value = { isDestroyed: () => false, webContents: {} }
    openForExtension.mockClear()
    const asked = { ...CALL, extensionId: 'screen-consent-needed' }
    expect(await invokeForScreen({ ...asked, method: 'cate.agent.open', args: {} })).toEqual({ needsConsent: 'agent', method: 'cate.agent.open' })
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(openForExtension).not.toHaveBeenCalled()
    expect(await invokeForScreen({ ...CALL, method: 'cate.editor.openFile', args: { path: 'a.ts' } })).toEqual({ error: 'unsupported', method: 'cate.editor.openFile' })
  })

  it('step 6: cate.panel.setTitle from a screen\'s panel is a change to the shared layout, never a forward to this app\'s window', async () => {
    const setTitle = vi.fn(async (panelId: string, _title: string) => panelId === 'p1')
    expect(await invokeForScreen({ ...CALL, setTitle, method: 'cate.panel.setTitle', args: { title: '  Q3 board ' } })).toEqual({ ok: true })
    expect(setTitle).toHaveBeenCalledWith('p1', 'Q3 board')
    // Not in the layout: refused, nothing said to have changed.
    const gone = vi.fn(async () => false)
    expect(await invokeForScreen({ ...CALL, setTitle: gone, method: 'cate.panel.setTitle', args: { title: 'X' } })).toEqual({ error: 'panel-not-in-window', method: 'cate.panel.setTitle' })
    // Another panel than its own is refused before anything changes.
    expect(await invokeForScreen({ ...CALL, setTitle, method: 'cate.panel.setTitle', args: { title: 'X', panelId: 'other' } })).toMatchObject({ ok: false })
    expect(await invokeForScreen({ ...CALL, setTitle, method: 'cate.panel.setTitle', args: { title: ' ' } })).toMatchObject({ method: 'cate.panel.setTitle', error: expect.any(String) })
    expect(setTitle).toHaveBeenCalledTimes(1)
    // This app's own window showing the same panel (the layout is shared) is never sent the title.
    const send = vi.fn()
    windowsById.set(41, { isDestroyed: () => false, webContents: { send, isDestroyed: () => false } })
    windowPanelList.value = [{ panelId: 'p1', type: 'extension', workspaceId: 'ws-server', ownerWindowId: 41 }]
    try {
      expect(await invokeForScreen({ ...CALL, setTitle, method: 'cate.panel.setTitle', args: { title: 'Q4 board' } })).toEqual({ ok: true })
      expect(setTitle).toHaveBeenLastCalledWith('p1', 'Q4 board')
      expect(send).not.toHaveBeenCalled()
    } finally { windowPanelList.value = []; windowsById.delete(41) }
    // Without the layout (an older wiring), it stays unsupported, as cate.panel.list does.
    expect(await invokeForScreen({ ...CALL, method: 'cate.panel.setTitle', args: { title: 'Q3 board' } })).toEqual({ error: 'unsupported', method: 'cate.panel.setTitle' })
    expect(await invokeForScreen({ ...CALL, setTitle, method: 'cate.panel.list', args: {} })).toMatchObject({ error: 'unsupported' })
  })

  it('cate.panel.list from a screen\'s panel is the shared layout\'s list; this app\'s window isn\'t asked (GAP-065)', async () => {
    const send = vi.fn()
    activeWindow.value = { isDestroyed: () => false, webContents: { send } }
    const listPanels = vi.fn(async () => [
      { panelId: 'p1', type: 'extension', title: 'Notes', owner: null, focused: false, extensionId: 'cate.kitchensink' },
      { panelId: 't1', type: 'terminal', title: 'zsh', owner: null, focused: false },
    ])
    try {
      expect(await invokeForScreen({ ...CALL, listPanels, method: 'cate.panel.list', args: {} })).toEqual([
        { panelId: 'p1', type: 'extension', title: 'Notes', owner: null, focused: false, extensionId: 'cate.kitchensink', item: null },
        { panelId: 't1', type: 'terminal', title: 'zsh', owner: null, focused: false },
      ])
      expect(listPanels).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()
    } finally { activeWindow.value = undefined }
  })

  it('a live cate.context.get from a screen\'s panel is refused: this app\'s focused window is never captured for it (GAP-065)', async () => {
    const send = vi.fn()
    activeWindow.value = { isDestroyed: () => false, webContents: { send } }
    try {
      expect(await invokeForScreen({ ...CALL, method: 'cate.context.get', args: { live: true } })).toEqual({ error: 'unsupported', method: 'cate.context.get' })
      expect(send).not.toHaveBeenCalled()
      // The held capture still answers, as on one computer.
      expect(await invokeForScreen({ ...CALL, method: 'cate.context.get', args: {} })).toMatchObject({ live: false })
    } finally { activeWindow.value = undefined }
  })

  it('T-I-23.2.45 a screen\'s grant is kept here: the call runs, and neither a screen nor this app\'s window is asked again', async () => {
    state.scopes = ['agent']
    activeWindow.value = { isDestroyed: () => false, webContents: {} }
    openForExtension.mockClear()
    const granted = { ...CALL, extensionId: 'screen-consent-granted' }
    keepScreenConsent('screen-consent-granted', 'agent')
    expect(await invokeForScreen({ ...granted, method: 'cate.agent.open', args: {} })).toEqual({ sessionId: 'sess-1' })
    expect(openForExtension).toHaveBeenCalledTimes(1)
    // This app's own window: the same grant, no dialog.
    expect(await dispatchCateInvoke({ extensionId: 'screen-consent-granted', workspaceId: 'ws-server', panelId: 'p1', forward: vi.fn() }, 'cate.agent.open', {})).toEqual({ sessionId: 'sess-1' })
    expect(showMessageBox).not.toHaveBeenCalled()
    // A capability with no prompt is never kept.
    keepScreenConsent('screen-consent-granted', 'secrets')
  })
})


describe('T-I-23.2.45 a joined screen\'s panel subscription, followed on the server (subscribeForScreen)', () => {
  const SUB = { extensionId: 'cate.kitchensink', workspaceId: 'ws-server', panelId: 'p1' }
  beforeEach(() => { storageListeners.clear(); storageAsked.length = 0; state.enabled = true })
  afterEach(() => { state.enabled = true })

  it('storage.change of the server\'s workspace goes to the screen until disposed', async () => {
    const send = vi.fn()
    const answer = await subscribeForScreen({ ...SUB, topic: 'storage.change', send }) as { dispose(): void }
    expect(storageAsked).toEqual([['cate.kitchensink', 'ws-server']])
    for (const listener of storageListeners) listener()
    expect(send).toHaveBeenCalledWith({})
    answer.dispose()
    expect(storageListeners.size).toBe(0)
  })

  it('a panel topic reaches the screen for the layout panel in the server\'s workspace, and stops when disposed', async () => {
    const send = vi.fn()
    const answer = await subscribeForScreen({ ...SUB, topic: 'data.change', send }) as { dispose(): void }
    const mine = (panel: { workspaceId: string; panelId: string }) => panel.workspaceId === 'ws-server' && panel.panelId === 'p1'
    expect(sendToPanels('data.change', { changed: ['r1'] }, mine)).toBe(1)
    expect(send).toHaveBeenCalledWith({ changed: ['r1'] })
    answer.dispose()
    expect(sendToPanels('data.change', { changed: ['r2'] }, mine)).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('off the server\'s list: not-enabled, nothing followed; the theme is the screen\'s; an unknown topic is unsupported', async () => {
    state.enabled = false
    expect(await subscribeForScreen({ ...SUB, topic: 'storage.change', send: vi.fn() })).toEqual({ error: 'not-enabled' })
    expect(storageAsked).toEqual([])
    state.enabled = true
    expect(await subscribeForScreen({ ...SUB, topic: 'theme.change', send: vi.fn() })).toEqual({ answerHere: true })
    expect(await subscribeForScreen({ ...SUB, topic: 'secrets.change', send: vi.fn() })).toEqual({ error: 'unsupported', topic: 'secrets.change' })
    expect(storageListeners.size).toBe(0)
  })
})

describe('a panel\'s creator never comes from the wire', () => {
  it('an extension\'s call loses any creatorActorId it sends; other arguments and other values pass as they are', () => {
    expect(withoutWireCreator({ type: 'browser', url: 'https://example.test', creatorActorId: 'agent:lead' })).toEqual({ type: 'browser', url: 'https://example.test' })
    const plain = { type: 'terminal' }
    expect(withoutWireCreator(plain)).toBe(plain)
    for (const value of [undefined, null, 'text', ['creatorActorId']]) expect(withoutWireCreator(value)).toBe(value)
  })
})

