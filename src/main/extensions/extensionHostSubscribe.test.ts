// =============================================================================
// CATE_HOST_SUBSCRIBE — repeated subscribes on ONE guest webContents must hook
// its 'destroyed' teardown at most once. A fresh 'destroyed' listener per
// subscribe would stack across subscribe/unsubscribe cycles and eventually trip
// Node's MaxListenersExceededWarning (unsubscribe removes the Subscription, not
// the hook), so the host dedups the hook per webContents.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Capture the ipcMain handlers so we can invoke CATE_HOST_SUBSCRIBE directly.
const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...a: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, cb: (...a: unknown[]) => unknown) => handlers.set(ch, cb),
    on: (ch: string, cb: (...a: unknown[]) => unknown) => handlers.set(ch, cb),
  },
  app: { on: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
}))

const IDENTITY = { extensionId: 'cate.kitchensink', workspaceId: 'ws-1' }
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    init: vi.fn(),
    refresh: vi.fn(async () => {}),
    getCatalogSources: () => [],
    refreshCatalog: vi.fn(async () => {}),
    isKnown: () => true,
    isEnabled: () => true,
    getManifest: () => ({ id: IDENTITY.extensionId, name: 'Kitchen Sink', panels: [] }),
  },
}))
vi.mock('./catalog', () => ({ getCachedCatalog: async () => [] }))
// The panels this guest's address was given to (proxyServerIdentity.test.ts covers how that is known).
const OWN_PANELS = ['panel-1', 'panel-2']
vi.mock('./proxyServer', () => ({
  getProxyUrlFor: vi.fn(),
  identityForGuestUrl: () => IDENTITY,
  guestOwnsPanel: (_url: string, panelId: unknown) => OWN_PANELS.includes(panelId as string),
  // No guest here is on a joined server's route (REQ-030): every call takes this computer's path.
  guestOnJoinedRoute: () => false,
}))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: { disposeForWebContents: vi.fn(), onChange: () => () => {} } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {} }))
vi.mock('./storage', () => ({ getExtensionStorage: async () => ({ onChange: () => () => {} }) }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: vi.fn() }))
vi.mock('../windowRegistry', () => ({ getActiveMainWindow: () => undefined }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [], subscribeWindowPanelRemoved: () => () => {} }))
vi.mock('../../shared/runtimeLocator', () => ({ LOCAL_RUNTIME_ID: 'local', parseLocator: (r: string) => ({ runtimeId: 'local', path: r }) }))
vi.mock('../settingsFile', () => ({ getAllSettings: () => ({}), getSetting: () => true }))
vi.mock('../themeBootCache', () => ({ resolveActiveTheme: () => ({}) }))
vi.mock('../ipc/notifications', () => ({ showOsNotification: vi.fn() }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { CATE_HOST_EVENT, CATE_HOST_INVOKE, CATE_HOST_SUBSCRIBE, CATE_HOST_UNSUBSCRIBE } from '../../shared/ipc-channels'
import { registerExtensionHandlers } from './extensionHostHandlers'
import { clearPanelSubscribers, sendToPanels } from './panelEvents'

function makeWebContents(id: number): { id: number; destroyedListeners: number; isDestroyed: () => boolean; getURL: () => string; once: (ev: string, cb: () => void) => void; send: () => void } {
  return {
    id,
    destroyedListeners: 0,
    isDestroyed: () => false,
    getURL: () => 'http://127.0.0.1:5555/ext/token/index.html',
    once(ev: string, _cb: () => void) { if (ev === 'destroyed') this.destroyedListeners++ },
    send: vi.fn(),
  }
}

beforeEach(() => {
  handlers.clear()
  clearPanelSubscribers()
  registerExtensionHandlers()
})

describe('CATE_HOST_SUBSCRIBE — destroyed hook dedup', () => {
  it('adds at most one destroyed listener across many subscribes on the same webContents', async () => {
    const subscribe = handlers.get(CATE_HOST_SUBSCRIBE)!
    const unsubscribe = handlers.get(CATE_HOST_UNSUBSCRIBE)!
    const wc = makeWebContents(42)
    const event = { sender: wc }
    const payload = { ...IDENTITY, panelId: 'panel-1', topic: 'storage.change' }

    for (let i = 0; i < 6; i++) {
      const res = await subscribe(event, payload)
      expect(res).toStrictEqual({ ok: true })
      await unsubscribe(event, { panelId: 'panel-1', topic: 'storage.change' })
    }
    // One resubscribe with no intervening unsubscribe, to be thorough.
    await subscribe(event, payload)

    expect(wc.destroyedListeners).toBe(1)
  })
})

describe('the panel a guest says it is (REQ-021.3, .4)', () => {
  const everyPanel = () => true

  it('T-U-064 a guest that names a panel its address was never given to subscribes to nothing and hears nothing', async () => {
    const subscribe = handlers.get(CATE_HOST_SUBSCRIBE)!
    const wc = makeWebContents(7)
    for (const topic of ['data.change', 'panel.context', 'panel.record', 'storage.change']) {
      await expect(subscribe({ sender: wc }, { ...IDENTITY, panelId: 'someone-elses-panel', topic })).resolves.toStrictEqual({ error: 'identity-mismatch' })
    }
    expect(sendToPanels('data.change', { item: 'itm_000001' }, everyPanel)).toBe(0)
    expect(sendToPanels('panel.context', { item: null }, everyPanel)).toBe(0)
    expect(wc.send).not.toHaveBeenCalled()
    // Nothing was hooked for a guest that was refused.
    expect(wc.destroyedListeners).toBe(0)
  })

  it('T-U-064 a guest hears the events of its own panels, each under the panel it was sent for', async () => {
    const subscribe = handlers.get(CATE_HOST_SUBSCRIBE)!
    const wc = makeWebContents(8)
    await expect(subscribe({ sender: wc }, { ...IDENTITY, panelId: 'panel-1', topic: 'data.change' })).resolves.toStrictEqual({ ok: true })
    await expect(subscribe({ sender: wc }, { ...IDENTITY, panelId: 'panel-2', topic: 'data.change' })).resolves.toStrictEqual({ ok: true })
    expect(sendToPanels('data.change', { item: 'itm_000001' }, panel => panel.panelId === 'panel-1')).toBe(1)
    expect(wc.send).toHaveBeenCalledWith(CATE_HOST_EVENT, { panelId: 'panel-1', topic: 'data.change', payload: { item: 'itm_000001' } })
  })

  it('T-U-064 a call made as a panel the guest is not is refused before it is run; an identity of another extension still is', async () => {
    const invoke = handlers.get(CATE_HOST_INVOKE)!
    const wc = makeWebContents(9)
    await expect(invoke({ sender: wc }, { ...IDENTITY, panelId: 'someone-elses-panel', method: 'cate.panel.context', args: {} })).resolves.toStrictEqual({ error: 'identity-mismatch', method: 'cate.panel.context' })
    await expect(invoke({ sender: wc }, { extensionId: 'another.extension', workspaceId: 'ws-1', panelId: 'panel-1', method: 'cate.version', args: {} })).resolves.toStrictEqual({ error: 'identity-mismatch', method: 'cate.version' })
    await expect(invoke({ sender: wc }, { ...IDENTITY, panelId: 'panel-1', method: 'cate.version', args: {} })).resolves.not.toMatchObject({ error: 'identity-mismatch' })
  })
})
