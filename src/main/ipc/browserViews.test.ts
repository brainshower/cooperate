// Browser view handlers — native browser views a window hosts: making them in the right store, capture, navigation, focus, the person's input, selection, page search and page icons
// Test Plans: phase-5-multi-agent-research §4.2, phase-2-actors-and-ownership §4.2, context-service §4.4.1, remote-connection §4.6.1
// NO-TRACE: capture, zoom, navigation, focus and page-search rules, and a remote panel's failed load
// saying the server needs an update, have no plan case; the page background and the focus
// hand-over are part of the E2E cases T-E-027 and T-E-013.
//
// Real: the window panel list, the browser view owners, the agent-browser automation registry,
// the panel write history and the actor store (in a temp folder standing for the app's data
// folder), and the IPC error wrapper.
// Faked: Electron (windows, WebContentsView guests, sessions, IPC), the window registry (windows
// report their panels), the logger (its warnings are what capture failures produce), and these
// project modules, each with its rules proven in its own tests:
//   • `../agents/takeOver` — hands a panel from an agent to the person through the agent runtime
//     (lock store, coding manager); the fake records the hand-over and can refuse it.
//   • `../webSecurity` — configures Electron sessions and guest contents.
//   • `./browserControl` — drives the agent browser; only its automation state is read here, and
//     that comes from the real automation registry.
//   • `../browserRoute` — picks a remote workspace's store from its server connection; the fake
//     maps 'ws-remote' to a server's store and refuses 'ws-half' (browserRoute.test.ts proves the
//     real pick).
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestTemp } from '../../test/testTempFolder'

type Listener = (...args: any[]) => any

const h = vi.hoisted(() => {
  const handlers = new Map<string, Listener>()
  const listeners = new Map<string, Listener>()
  let owner: any = null
  let focused: any = null
  let nextId = 100
  const guests: any[] = []
  const views: any[] = []
  const takeOver = vi.fn<(workspaceId: string, panelId: string, actorId: string) => { ok: boolean }>(() => ({ ok: true }))
  const warn = vi.fn<(message: string, details: Record<string, any>) => void>()

  function emitter() {
    const events = new Map<string, Listener[]>()
    return {
      on: (name: string, listener: Listener) => {
        events.set(name, [...(events.get(name) ?? []), listener])
      },
      prependListener: (name: string, listener: Listener) => events.set(name, [listener, ...(events.get(name) ?? [])]),
      removeListener: (name: string, listener: Listener) => events.set(name, (events.get(name) ?? []).filter(item => item !== listener)),
      once: (name: string, listener: Listener) => {
        const wrapped: Listener = (...args) => {
          events.set(name, (events.get(name) ?? []).filter((item) => item !== wrapped))
          listener(...args)
        }
        events.set(name, [...(events.get(name) ?? []), wrapped])
      },
      emit: (name: string, ...args: any[]) => {
        for (const listener of [...(events.get(name) ?? [])]) listener(...args)
      },
      isDestroyed: vi.fn<() => boolean>(() => false),
    }
  }

  function guest() {
    const contents = {
      ...emitter(),
      id: nextId++,
      session: { fetch: async (_url: string, _init?: unknown): Promise<unknown> => { throw new Error('no fetch') } },
      executeJavaScript: async (_code: string): Promise<unknown> => undefined,
      getURL: vi.fn<() => string>(() => 'about:blank'),
      getTitle: () => '',
      isLoading: vi.fn<() => boolean>(() => false),
      reload: vi.fn<() => void>(),
      loadURL: vi.fn<(url: string) => Promise<void>>(async () => {}),
      capturePage: vi.fn<() => Promise<unknown>>(),
      setZoomFactor: vi.fn<(factor: number) => void>(),
      getZoomFactor: vi.fn<() => number>(() => 1),
      navigationHistory: {
        canGoBack: () => false,
        canGoForward: () => false,
      },
      close: vi.fn<() => void>(),
      focus: vi.fn<() => void>(),
      isFocused: () => focused === contents,
    }
    guests.push(contents)
    return contents
  }

  return {
    handlers,
    listeners,
    guests,
    views,
    emitter,
    guest,
    setOwner: (next: any) => { owner = next },
    getOwner: () => owner,
    setFocused: (next: any) => { focused = next },
    getFocused: () => focused,
    takeOver,
    warn,
    partitions: [] as string[],
    storesNeedingUpdate: new Set<string>(),
    windows: new Set<number>(),
    userData: '',
  }
})

vi.mock(import('electron'), () => ({
  app: { getPath: () => h.userData },
  BrowserWindow: { fromWebContents: () => h.getOwner(), getFocusedWindow: () => h.getOwner() },
  webContents: { getFocusedWebContents: () => h.getFocused() },
  ipcMain: {
    handle: (channel: string, handler: Listener) => h.handlers.set(channel, handler),
    on: (channel: string, listener: Listener) => h.listeners.set(channel, listener),
  },
  session: { fromPartition: (partition: string) => { h.partitions.push(partition); return {} } },
  WebContentsView: class {
    webContents = h.guest()
    setBackgroundColor = vi.fn<(color: string) => void>()
    setVisible = vi.fn<(visible: boolean) => void>()
    setBounds = vi.fn<(bounds: unknown) => void>()
    constructor() { h.views.push(this) }
  },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({
  getWindowType: (id: number) => (h.windows.has(id) ? 'main' : undefined),
  getWindow: (id: number) => (h.windows.has(id) ? { id, isDestroyed: () => false } : undefined),
  broadcastToAll: () => {},
  sendToWindow: () => {},
  focusWindow: () => {},
  onWindowClosed: () => {},
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../agents/takeOver'), () => ({ getTakeOver: async () => ({ takeOver: h.takeOver }) }) as unknown as typeof import('../agents/takeOver'))
vi.mock(import('../logger'), () => ({ default: { warn: h.warn, error: () => {}, info: () => {}, debug: () => {} } }) as unknown as typeof import('../logger'))
vi.mock(import('../webSecurity'), () => ({
  configureBrowserGuestSession: () => {},
  getBrowserGuestPreloadPath: () => '/tmp/preload.js',
  installBrowserGuestContents: () => {},
}) as unknown as typeof import('../webSecurity'))
vi.mock(import('./browserControl'), async () => ({
  isAgentBrowserAutomationActive: (await import('../browser/automationRegistry')).isAgentBrowserAutomationActive,
  watchDownloadsForSession: () => {},
}) as unknown as typeof import('./browserControl'))
vi.mock(import('../browserRoute'), () => ({
  browserStoreFor: async (request: { workspaceIds: Array<string | undefined>, partition: string, jar?: string }) => {
    if (request.workspaceIds.includes('ws-remote')) return `persist:browser-remote-${request.jar === 'research' ? 'research-' : ''}srv`
    if (request.workspaceIds.includes('ws-half')) return null
    return request.partition
  },
  browserRouteNeedsServerUpdate: (store: string) => h.storesNeedingUpdate.has(store),
}) as unknown as typeof import('../browserRoute'))

const {
  BROWSER_VIEW_BOUNDS,
  BROWSER_VIEW_COMMAND,
  BROWSER_VIEW_CREATE,
  BROWSER_VIEW_EVENT,
  BROWSER_VIEW_GUEST_MESSAGE,
} = await import('../../shared/ipc-channels')
const { registerBrowserViewHandlers } = await import('./browserViews')
const { preserveBrowserAutomationFocus } = await import('../browser/automationFocus')
const { beginAgentBrowserAutomation, endAgentBrowserAutomation } = await import('../browser/automationRegistry')
const { setWindowPanels } = await import('../windowPanels')
const { panelWriteHistory } = await import('../panelWriteHistory')
const { actorStore } = await import('../actorStore')

/** The window (id 7) reports browser-1 in workspace 'ws', owned by an agent; other rows come per test. */
function reportPanels(...extra: Array<{ panelId: string, workspaceId: string }>): void {
  h.windows.add(7)
  setWindowPanels(7, [
    { panelId: 'browser-1', type: 'browser', title: 'Browser', workspaceId: 'ws', owner: 'agent:one' },
    ...extra.map(row => ({ ...row, type: 'browser' as const, title: 'Browser' })),
  ])
}

/** Agent-browser automation of one guest, ended after the test. */
const automating = new Set<number>()
function automate(guest: { id: number }, active: boolean): void {
  if (active && !automating.has(guest.id)) { beginAgentBrowserAutomation(guest.id); automating.add(guest.id) }
  if (!active && automating.has(guest.id)) { endAgentBrowserAutomation(guest.id); automating.delete(guest.id) }
}

let human: { id: string }

beforeAll(() => {
  h.userData = fs.realpathSync(makeTestTemp('browser-views-'))
  human = actorStore.initializeProcess('ana')
})

beforeEach(() => {
  h.handlers.clear()
  h.listeners.clear()
  h.guests.length = 0
  h.views.length = 0
  h.partitions.length = 0
  h.storesNeedingUpdate.clear()
  h.setFocused(null)
  reportPanels()
})

afterEach(() => {
  for (const id of [...automating]) { endAgentBrowserAutomation(id); automating.delete(id) }
  for (const id of h.windows) setWindowPanels(id, [])
  h.windows.clear()
  vi.restoreAllMocks()
})

afterAll(() => {
  actorStore.flushSync()
  fs.rmSync(h.userData, { recursive: true, force: true })
})

describe('native browser view ownership', () => {

  async function createOwnedView(): Promise<{ guest: any; ownerContents: any }> {
    const ownerContents = {
      ...h.emitter(),
      focus: vi.fn<() => void>(),
      send: vi.fn<(channel: string, payload: any) => void>(),
      sendInputEvent: vi.fn<(event: unknown) => void>(),
    }
    const owner = {
      ...h.emitter(),
      id: 7,
      webContents: ownerContents,
      contentView: {
        addChildView: vi.fn<(view: unknown) => void>(),
        removeChildView: vi.fn<(view: unknown) => void>(),
      },
      getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
      isDestroyed: () => false,
      isFocused: vi.fn<() => boolean>(() => true),
    }
    h.setOwner(owner)
    registerBrowserViewHandlers()
    await h.handlers.get(BROWSER_VIEW_CREATE)!(
      { sender: ownerContents },
      { panelId: 'browser-1', partition: 'persist:browser-research' },
    )
    return { guest: h.guests.at(-1), ownerContents }
  }

  async function capture(guest: any, ownerContents: any): Promise<unknown> {
    return h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'capturePage' },
    )
  }

  it('reapplies current native zoom when Chromium restores a saved 22.5% site zoom on navigation', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.listeners.get(BROWSER_VIEW_BOUNDS)!({ sender: ownerContents }, 'browser-1', guest.id, {
      rect: { x: 10, y: 20, width: 400, height: 300 }, rendererSize: { width: 800, height: 600 },
      visible: true, zoomFactor: 0.75,
    })
    guest.setZoomFactor.mockClear()
    guest.getZoomFactor.mockReturnValue(0.225)
    guest.emit('did-navigate', {}, 'https://page.example')
    expect(guest.setZoomFactor).toHaveBeenCalledWith(0.75)
    guest.getZoomFactor.mockReturnValue(0.75)
    guest.emit('did-navigate', {}, 'https://page.example/next')
    expect(guest.setZoomFactor).toHaveBeenCalledExactlyOnceWith(0.75)
  })

  const shownLayout = { rect: { x: 10, y: 20, width: 400, height: 300 }, rendererSize: { width: 800, height: 600 }, visible: true, zoomFactor: 1.5 }

  function show(guest: any, ownerContents: any, layout: typeof shownLayout = shownLayout): void {
    h.listeners.get(BROWSER_VIEW_BOUNDS)!({ sender: ownerContents }, 'browser-1', guest.id, layout)
  }

  it('returns a JPEG preview after successful capture', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const toJPEG = vi.fn<(quality: number) => Buffer>(() => Buffer.from('preview'))
    guest.capturePage.mockResolvedValue({ isEmpty: () => false, toJPEG })
    await expect(capture(guest, ownerContents)).resolves.toBe('data:image/jpeg;base64,cHJldmlldw==')
    expect(toJPEG).toHaveBeenCalledWith(72)
    expect(h.warn).not.toHaveBeenCalled()
  })

  it('returns null for an empty captured image', async () => {
    const { guest, ownerContents } = await createOwnedView()
    guest.capturePage.mockResolvedValue({ isEmpty: () => true })
    await expect(capture(guest, ownerContents)).resolves.toBeNull()
    expect(h.warn).not.toHaveBeenCalled()
  })

  it.each(['UnknownVizError', 'Current display surface not available for capture'])('returns null and warns for a visible panel\'s native capture failure %s', async (message) => {
    const { guest, ownerContents } = await createOwnedView()
    show(guest, ownerContents)
    guest.capturePage.mockRejectedValue(new Error(message))
    await expect(capture(guest, ownerContents)).resolves.toBeNull()
    expect(h.warn).toHaveBeenCalledWith('[browserView:capturePage] Preview capture failed', expect.objectContaining({
      error: message, panelId: 'browser-1', guestId: guest.id, elapsedMs: expect.any(Number), suppressedFailures: 0,
      start: { visible: true, bounds: shownLayout.rect, zoomFactor: 1.5, loading: false, destroyed: false, navigationGeneration: 0 },
      completion: { visible: true, bounds: shownLayout.rect, zoomFactor: 1.5, loading: false, destroyed: false, navigationGeneration: 0 },
    }))
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain('about:blank')
  })

  it('records layout and navigation changes while capture is pending', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
    show(guest, ownerContents)
    let reject!: (error: Error) => void
    guest.capturePage.mockReturnValue(new Promise((_resolve, fail) => { reject = fail }))
    const pending = capture(guest, ownerContents)
    const moved = { ...shownLayout, rect: { x: 30, y: 40, width: 400, height: 300 }, zoomFactor: 1 }
    show(guest, ownerContents, moved)
    guest.isLoading.mockReturnValue(true)
    guest.emit('did-start-navigation', {}, 'https://private.example', false, true)
    clock.mockReturnValue(125)
    reject(new Error('UnknownVizError'))
    await expect(pending).resolves.toBeNull()
    expect(h.warn.mock.calls[0][1]).toMatchObject({
      elapsedMs: 25,
      start: { visible: true, bounds: shownLayout.rect, zoomFactor: 1.5, loading: false, navigationGeneration: 0 },
      completion: { visible: true, bounds: moved.rect, zoomFactor: 1, loading: true, navigationGeneration: 1 },
    })
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain('private.example')
  })

  it('safely diagnoses a guest destroyed during capture', async () => {
    const { guest, ownerContents } = await createOwnedView()
    show(guest, ownerContents)
    let reject!: (error: Error) => void
    guest.capturePage.mockReturnValue(new Promise((_resolve, fail) => { reject = fail }))
    const pending = capture(guest, ownerContents)
    guest.isDestroyed.mockReturnValue(true)
    guest.isLoading.mockImplementation(() => { throw new Error('Object has been destroyed') })
    guest.emit('destroyed')
    reject(new Error('Frame Gone'))
    await expect(pending).resolves.toBeNull()
    expect(h.warn.mock.calls[0][1].completion).toMatchObject({ destroyed: true, loading: null, navigationGeneration: 1 })
  })

  it('tolerates a diagnostic loading read failing on a live guest', async () => {
    const { guest, ownerContents } = await createOwnedView()
    show(guest, ownerContents)
    guest.isLoading.mockImplementation(() => { throw new Error('Unavailable') })
    guest.capturePage.mockRejectedValue(new Error('UnknownVizError'))
    await expect(capture(guest, ownerContents)).resolves.toBeNull()
    expect(h.warn.mock.calls[0][1].start.loading).toBeNull()
  })

  it('log.warn:browserView-capturePage-Preview-capture-failed — a hidden panel\'s failed preview capture is not a warning', async () => {
    const { guest, ownerContents } = await createOwnedView()
    guest.capturePage.mockRejectedValue(new Error('UnknownVizError'))
    await expect(capture(guest, ownerContents)).resolves.toBeNull()
    show(guest, ownerContents, { ...shownLayout, visible: false })
    await expect(capture(guest, ownerContents)).resolves.toBeNull()
    expect(h.warn).not.toHaveBeenCalled()
  })

  it('log.warn:browserView-capturePage-Preview-capture-failed — a panel hidden while its capture is pending is not a warning', async () => {
    const { guest, ownerContents } = await createOwnedView()
    show(guest, ownerContents)
    let reject!: (error: Error) => void
    guest.capturePage.mockReturnValue(new Promise((_resolve, fail) => { reject = fail }))
    const pending = capture(guest, ownerContents)
    show(guest, ownerContents, { ...shownLayout, visible: false })
    reject(new Error('UnknownVizError'))
    await expect(pending).resolves.toBeNull()
    expect(h.warn).not.toHaveBeenCalled()
  })

  it('log.warn:browserView-capturePage-Preview-capture-failed — a visible panel warns once until a capture of it succeeds', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    show(guest, ownerContents)
    guest.capturePage.mockRejectedValue(new Error('UnknownVizError'))
    for (const at of [0, 1, 30_000, 600_000]) {
      clock.mockReturnValue(at)
      await capture(guest, ownerContents)
    }
    expect(h.warn).toHaveBeenCalledExactlyOnceWith('[browserView:capturePage] Preview capture failed', expect.objectContaining({ error: 'UnknownVizError' }))
    guest.capturePage.mockResolvedValueOnce({ isEmpty: () => false, toJPEG: () => Buffer.from('preview') })
    await expect(capture(guest, ownerContents)).resolves.toBe('data:image/jpeg;base64,cHJldmlldw==')
    await capture(guest, ownerContents)
    await capture(guest, ownerContents)
    expect(h.warn).toHaveBeenCalledTimes(2)
    expect(h.warn.mock.calls[1][1].suppressedFailures).toBe(3)
  })

  it('does not rate-limit another view using the same panel ID', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(0)
    for (let index = 0; index < 2; index++) {
      const { guest, ownerContents } = await createOwnedView()
      show(guest, ownerContents)
      guest.capturePage.mockRejectedValue(new Error('UnknownVizError'))
      await capture(guest, ownerContents)
    }
    expect(h.warn).toHaveBeenCalledTimes(2)
  })

  it('still rejects JPEG encoding failures', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const failure = new Error('Encoding failed')
    guest.capturePage.mockResolvedValue({ isEmpty: () => false, toJPEG: () => { throw failure } })
    await expect(capture(guest, ownerContents)).rejects.toBe(failure)
    expect(h.warn).not.toHaveBeenCalled()
  })

  it.each(['automatic', 'manual', 'replacement', 'ordinary'])('handles %s navigation during a failed initial GET', async mode => {
    const { guest, ownerContents } = await createOwnedView()
    const command = (value: object) => h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender: ownerContents }, 'browser-1', guest.id, value)
    const url = 'https://fixture.example/'
    vi.useFakeTimers()
    try {
      await command({ op: 'loadURL', url, restoring: mode !== 'ordinary' })
      guest.emit('did-start-navigation', {}, url, false, true)
      guest.emit('did-fail-load', {}, -101, 'ERR_CONNECTION_RESET', url, true)
      expect(ownerContents.send.mock.calls.at(-1)[1].retryAttempt).toBe(mode === 'ordinary' ? undefined : 1)
      if (mode === 'manual') await command({ op: 'reload' })
      if (mode === 'replacement') await command({ op: 'loadURL', url: 'https://other.example/' })
      vi.advanceTimersByTime(10000)
      expect(guest.reload).toHaveBeenCalledTimes(mode === 'automatic' || mode === 'manual' ? 1 : 0)
      expect(guest.focus).not.toHaveBeenCalled()
      guest.emit('destroyed')
    } finally { vi.useRealTimers() }
  })

  it.each([{ code: 'ERR_ABORTED' }, { errno: -3 }])('resolves canceled navigation quietly for %j', async (failure) => {
    const { guest, ownerContents } = await createOwnedView()
    guest.loadURL.mockRejectedValueOnce(Object.assign(new Error('Navigation canceled'), failure))
    await expect(h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'loadURL', url: 'about:blank' },
    )).resolves.toBeNull()
  })

  it('resolves a pending navigation canceled when its view closes', async () => {
    const { guest, ownerContents } = await createOwnedView()
    let rejectLoad!: (error: Error) => void
    guest.loadURL.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectLoad = reject }))
    const pending = h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'loadURL', url: 'about:blank' },
    )
    guest.isDestroyed.mockReturnValue(true)
    guest.emit('destroyed')
    rejectLoad(Object.assign(new Error('Navigation canceled'), { code: 'ERR_ABORTED', errno: -3 }))
    await expect(pending).resolves.toBeNull()
  })

  // Switching to a workspace recreates its browser views, which start loading the start page;
  // switching away within moments destroys them mid-load, and Electron rejects with ERR_FAILED.
  it('resolves quietly when the view is destroyed mid-load and Electron reports ERR_FAILED', async () => {
    const { guest, ownerContents } = await createOwnedView()
    let rejectLoad!: (error: Error) => void
    guest.loadURL.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectLoad = reject }))
    const pending = h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'loadURL', url: 'about:blank' },
    )
    guest.isDestroyed.mockReturnValue(true)
    guest.emit('destroyed')
    rejectLoad(Object.assign(new Error("ERR_FAILED (-2) loading 'about:blank'"), { code: 'ERR_FAILED', errno: -2 }))
    await expect(pending).resolves.toBeNull()
  })

  it('still rejects ERR_FAILED from a view that is alive: that is a real failure', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const failure = Object.assign(new Error("ERR_FAILED (-2) loading 'https://example.com'"), { code: 'ERR_FAILED', errno: -2 })
    guest.loadURL.mockRejectedValueOnce(failure)
    await expect(h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'loadURL', url: 'https://example.com' },
    )).rejects.toBe(failure)
  })

  it('rethrows genuine navigation failures', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const failure = Object.assign(new Error('Name not resolved'), { code: 'ERR_NAME_NOT_RESOLVED', errno: -105 })
    guest.loadURL.mockRejectedValueOnce(failure)
    await expect(h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'loadURL', url: 'https://missing.invalid' },
    )).rejects.toBe(failure)
  })

  it('returns browser state after a successful navigation', async () => {
    const { guest, ownerContents } = await createOwnedView()
    guest.getURL.mockReturnValue('https://example.com')
    await expect(h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'loadURL', url: 'https://example.com' },
    )).resolves.toMatchObject({ url: 'https://example.com' })
  })

  it('returns null when contents are destroyed before a successful load resumes', async () => {
    const { guest, ownerContents } = await createOwnedView()
    guest.loadURL.mockImplementationOnce(async () => { guest.isDestroyed.mockReturnValue(true) })
    await expect(h.handlers.get(BROWSER_VIEW_COMMAND)!(
      { sender: ownerContents }, 'browser-1', guest.id, { op: 'loadURL', url: 'about:blank' },
    )).resolves.toBeNull()
    expect(guest.getURL).toHaveBeenCalledExactlyOnceWith() // Only the initial view state.
  })

  // A page with no background of its own must not show the
  // renderer's frame through it (black text on black in dark themes).
  // Covers part of the E2E case T-E-027 at the unit level.
  it('a live page gets Chromium\'s opaque white base at its first DOM-ready; the start page and loading stay clear', async () => {
    const { guest } = await createOwnedView()
    const view = h.views[0]
    expect(view.setBackgroundColor.mock.calls).toStrictEqual([['#00000000']])
    // The start page (about:blank) sits under the panel's own UI.
    guest.emit('dom-ready')
    expect(view.setBackgroundColor.mock.calls).toStrictEqual([['#00000000']])
    guest.getURL.mockReturnValue('http://127.0.0.1:4000/page?name=plain')
    guest.emit('dom-ready')
    expect(view.setBackgroundColor.mock.calls).toStrictEqual([['#00000000'], ['#ffffff']])
    // Later navigations keep the base, like any browser.
    guest.getURL.mockReturnValue('about:blank')
    guest.emit('dom-ready')
    guest.getURL.mockReturnValue('http://127.0.0.1:4000/page?name=next')
    guest.emit('dom-ready')
    expect(view.setBackgroundColor.mock.calls).toStrictEqual([['#00000000'], ['#ffffff']])
  })

  // Covers: T-U-5.2.20
  // Requirement: REQ-036: Mouse and keyboard input events inside a browser guest shall not by themselves take the panel over, whether or not an agent is driving the page.
  it('native guest inspection preserves ownership, including mouse and keyboard input', async () => {
    const { guest } = await createOwnedView()
    automate(guest, true)
    guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
    guest.emit('before-input-event', {}, { type: 'keyDown' })
    await Promise.resolve()
    expect(h.takeOver).not.toHaveBeenCalled()
    automate(guest, false)
    guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
    guest.emit('before-input-event', {}, { type: 'keyDown' })
    await Promise.resolve()
    expect(h.takeOver).not.toHaveBeenCalled()
  })

  // Covers part of the E2E case T-E-013 (REQ-015 AC4) at the unit level.
  it('a human mouseDown forwards a focus event to the owner; agent automation and the guest\'s own focus event do not', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const focusEvents = () => ownerContents.send.mock.calls.filter(([channel, payload]: [string, { type: string }]) => channel === BROWSER_VIEW_EVENT && payload.type === 'focus')
    // The guest's own `focus` (fires on load too) never adopts.
    guest.emit('focus')
    expect(focusEvents()).toHaveLength(0)
    // A press while agent-browser automation drives this guest is not the user's.
    automate(guest, true)
    guest.emit('before-mouse-event', { preventDefault: () => {} }, { type: 'mouseDown', modifiers: [] })
    expect(focusEvents()).toHaveLength(0)
    // A human press adopts.
    automate(guest, false)
    guest.emit('before-mouse-event', { preventDefault: () => {} }, { type: 'mouseDown', modifiers: [] })
    expect(focusEvents()).toHaveLength(1)
    expect(focusEvents()[0][1]).toMatchObject({ type: 'focus', panelId: 'browser-1', webContentsId: guest.id })
    // Other mouse input is not a press.
    guest.emit('before-mouse-event', { preventDefault: () => {} }, { type: 'mouseUp', modifiers: [] })
    guest.emit('before-mouse-event', { preventDefault: () => {} }, { type: 'mouseMove', modifiers: [] })
    expect(focusEvents()).toHaveLength(1)
  })

  it('keeps typing in the host when a browser takes native focus during load, but honors a click', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.setFocused(ownerContents)
    ownerContents.emit('focus')
    h.setFocused(guest)
    guest.emit('focus')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(ownerContents.focus).toHaveBeenCalledExactlyOnceWith()

    ownerContents.emit('focus')
    guest.emit('focus')
    guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(ownerContents.focus).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps input in a browser form when another page grabs focus after automation ends', async () => {
    reportPanels({ panelId: 'browser-2', workspaceId: 'ws' })
    const { guest, ownerContents } = await createOwnedView()
    await h.handlers.get(BROWSER_VIEW_CREATE)!(
      { sender: ownerContents },
      { panelId: 'browser-2', partition: 'persist:browser-research' },
    )
    const other = h.guests.at(-1)
    expect(other).not.toBe(guest)
    h.setFocused(guest)
    guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
    await preserveBrowserAutomationFocus(async () => {})
    h.setFocused(other)
    other.emit('focus')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(guest.focus).toHaveBeenCalledExactlyOnceWith()
  })

  it('returns native keyboard focus to the renderer before the browser command finishes', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.setFocused(ownerContents)
    await preserveBrowserAutomationFocus(async () => {
      h.setFocused(guest)
      guest.emit('focus')
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(ownerContents.focus).toHaveBeenCalledExactlyOnceWith()
    })
    expect(ownerContents.focus).toHaveBeenCalledExactlyOnceWith()
  })

  it('lets the user activate the browser while a focus restoration is pending', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.setFocused(ownerContents)
    await preserveBrowserAutomationFocus(async () => {
      h.setFocused(guest)
      guest.emit('focus')
      automate(guest, true)
      await h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender: ownerContents }, 'browser-1', guest.id, { op: 'focus' })
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(guest.focus).toHaveBeenCalledExactlyOnceWith()
      expect(ownerContents.focus).not.toHaveBeenCalled()
    })
  })

  it('leaves focus with the OS when the window loses it during automation', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.setFocused(ownerContents)
    await preserveBrowserAutomationFocus(async () => {
      h.setFocused(guest)
      guest.emit('focus')
      h.getOwner().emit('blur')
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(ownerContents.focus).not.toHaveBeenCalled()
    })
  })

  it('ignores deferred browser focus requests after the user leaves the window', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.getOwner().isFocused.mockReturnValue(false)
    await h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender: ownerContents }, 'browser-1', guest.id, { op: 'focus' })
    expect(guest.focus).not.toHaveBeenCalled()
  })

  // Requirement: REQ-026: When the person writes in a browser guest and no agent input is in flight, the app shall record the write in the panel's history as the person's.
  it('AUX-2.2.25 records a trusted guest write when no agent input is in flight', async () => {
    const { guest } = await createOwnedView()
    const before = panelWriteHistory('ws', 'browser-1').length

    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.(
      { sender: guest },
      'cate-browser-human-write',
      { action: 'type' },
    )

    await vi.waitFor(() => expect(panelWriteHistory('ws', 'browser-1')).toHaveLength(before + 1))
    expect(panelWriteHistory('ws', 'browser-1').at(-1)).toMatchObject({ actorId: human.id, action: 'type', targetId: 'browser-1' })
    expect(h.takeOver).toHaveBeenCalledExactlyOnceWith('ws', 'browser-1', 'human:window:7')
  })

  it.each([
    { action: 'navigate', recorded: 'navigate' },
    { action: 'change', recorded: 'type' },
    { action: 'submit', recorded: 'type' },
  ])('records a guest $action as a $recorded write', async ({ action, recorded }) => {
    const { guest } = await createOwnedView()
    const before = panelWriteHistory('ws', 'browser-1').length

    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: guest }, 'cate-browser-human-write', { action })

    await vi.waitFor(() => expect(panelWriteHistory('ws', 'browser-1')).toHaveLength(before + 1))
    expect(panelWriteHistory('ws', 'browser-1').at(-1)).toMatchObject({ actorId: human.id, action: recorded })
  })

  it('takes over only a panel this window reports: the same panel id in another window does not count', async () => {
    const { guest } = await createOwnedView()
    const before = panelWriteHistory('ws', 'browser-1').length
    // Window 7's report drops out of the union while it is gone; window 8 reports the same panel id.
    h.windows.delete(7)
    h.windows.add(8)
    setWindowPanels(8, [{ panelId: 'browser-1', type: 'browser', title: 'Browser', workspaceId: 'ws-8' }])

    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: guest }, 'cate-browser-human-write', { action: 'type' })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(h.takeOver).not.toHaveBeenCalled()

    // Positive control: once this window reports the panel, the same write takes it over.
    h.windows.add(7)
    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: guest }, 'cate-browser-human-write', { action: 'type' })
    await vi.waitFor(() => expect(h.takeOver).toHaveBeenCalledExactlyOnceWith('ws', 'browser-1', 'human:window:7'))
    expect(panelWriteHistory('ws', 'browser-1')).toHaveLength(before + 1)
  })

  it('ignores generic click signals, unknown guests and background navigation', async () => {
    const { guest } = await createOwnedView()
    const before = panelWriteHistory('ws', 'browser-1').length
    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: guest }, 'cate-browser-human-write', { action: 'click' })
    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: { id: -1 } }, 'cate-browser-human-write', { action: 'type' })
    guest.emit('did-navigate', {}, 'https://background.example')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(h.takeOver).not.toHaveBeenCalled()
    expect(panelWriteHistory('ws', 'browser-1')).toHaveLength(before)
  })

  it('reports a guest takeover failure visibly and omits write history', async () => {
    const { guest, ownerContents } = await createOwnedView()
    const before = panelWriteHistory('ws', 'browser-1').length
    h.takeOver.mockReturnValueOnce({ ok: false })
    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: guest }, 'cate-browser-human-write', { action: 'type' })
    await vi.waitFor(() => expect(ownerContents.send).toHaveBeenCalledWith(BROWSER_VIEW_EVENT, expect.objectContaining({
      type: 'human-write-error', panelId: 'browser-1', errorDescription: expect.stringContaining('Could not take control'),
    })))
    expect(panelWriteHistory('ws', 'browser-1')).toHaveLength(before)
  })

  it('marks a refused takeover with a reason so the panel shows its own message', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.takeOver.mockReturnValueOnce({ ok: false })
    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: guest }, 'cate-browser-human-write', { action: 'type' })
    await vi.waitFor(() => expect(ownerContents.send).toHaveBeenCalledWith(BROWSER_VIEW_EVENT, expect.objectContaining({
      type: 'human-write-error',
      reason: 'take-over-refused',
      errorDescription: 'Could not take control of this browser panel.',
    })))
  })

  it('reports a takeover that breaks with its own error and no refusal reason', async () => {
    const { guest, ownerContents } = await createOwnedView()
    h.takeOver.mockImplementationOnce(() => { throw new Error('lock store unavailable') })

    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.({ sender: guest }, 'cate-browser-human-write', { action: 'type' })

    await vi.waitFor(() => expect(ownerContents.send).toHaveBeenCalledWith(BROWSER_VIEW_EVENT, expect.objectContaining({ type: 'human-write-error' })))
    const [, sent] = ownerContents.send.mock.calls.find(([, event]: [string, { type: string }]) => event.type === 'human-write-error')
    expect(sent).toMatchObject({ errorDescription: 'lock store unavailable' })
    expect(sent).not.toHaveProperty('reason')
  })

  // Requirement: REQ-026: When a write in a browser guest comes from agent input, the app shall not record it in the panel's history as the person's.
  it('AUX-2.2.26 does not attribute an agent input event to the human', async () => {
    const { guest } = await createOwnedView()
    const before = panelWriteHistory('ws', 'browser-1').length
    automate(guest, true)

    h.listeners.get(BROWSER_VIEW_GUEST_MESSAGE)?.(
      { sender: guest },
      'cate-browser-human-write',
      { action: 'type' },
    )

    await new Promise<void>(resolve => setImmediate(resolve))
    expect(panelWriteHistory('ws', 'browser-1')).toHaveLength(before)
    expect(h.takeOver).not.toHaveBeenCalled()
  })

  const wheel = (guest: any, modifiers: string[], deltaY: number) => {
    const prevented = vi.fn<() => void>()
    guest.emit('before-mouse-event', { preventDefault: prevented }, { type: 'mouseWheel', x: 20, y: 30, deltaY, modifiers })
    return prevented
  }

  it('forwards a modifier-wheel zoom to the window at the page\'s place in it', async () => {
    const { guest, ownerContents } = await createOwnedView()
    show(guest, ownerContents, { rect: { x: 100, y: 50, width: 400, height: 300 }, rendererSize: { width: 800, height: 600 }, visible: true, zoomFactor: 1 })

    const prevented = wheel(guest, ['meta'], -12)

    expect(prevented).toHaveBeenCalledExactlyOnceWith()
    expect(ownerContents.sendInputEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'mouseWheel', x: 120, y: 80, deltaY: -12, modifiers: ['meta'] }))
  })

  it('leaves a plain wheel to the page', async () => {
    const { guest, ownerContents } = await createOwnedView()
    show(guest, ownerContents)

    const prevented = wheel(guest, [], 12)

    expect(prevented).not.toHaveBeenCalled()
    expect(ownerContents.sendInputEvent).not.toHaveBeenCalled()
  })

  it.each([
    { cause: 'the owner renderer navigates', replace: (contents: any) => contents.emit('did-start-navigation', {}, 'file:///renderer.html', false, true) },
    { cause: 'the owner renderer process is gone', replace: (contents: any) => contents.emit('render-process-gone', {}, { reason: 'crashed' }) },
  ])('closes the window\'s views when $cause', async ({ replace }) => {
    const { guest, ownerContents } = await createOwnedView()

    replace(ownerContents)

    expect(h.getOwner().contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(h.views[0])
    expect(guest.close).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    { where: 'within its page', isSameDocument: true, isMainFrame: true },
    { where: 'in a subframe', isSameDocument: false, isMainFrame: false },
  ])('keeps the views when the owner renderer navigates $where', async ({ isSameDocument, isMainFrame }) => {
    const { guest, ownerContents } = await createOwnedView()

    ownerContents.emit('did-start-navigation', {}, 'file:///renderer.html#panel', isSameDocument, isMainFrame)

    expect(guest.close).not.toHaveBeenCalled()
  })

  // Requirement: REQ-039: When the context service reads a browser panel's selection, the first non-empty trimmed selection among its frames in document order shall be used; all-empty frames give none, a failing frame is skipped, and a closed guest gives none (AC5, AC6, AC8).
  describe('T-U-059 readSelection walks the page\'s frames for the selection', () => {
    const frame = (value: string | (() => never)) => ({
      executeJavaScript: vi.fn<(code: string) => Promise<unknown>>(async () => (typeof value === 'function' ? value() : value)),
    })
    const read = (guest: any, ownerContents: any) =>
      h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender: ownerContents }, 'browser-1', guest.id, { op: 'readSelection' })

    it('the first non-empty trimmed selection in document order wins', async () => {
      const { guest, ownerContents } = await createOwnedView()
      const frames = [frame('   '), frame('  from the iframe \n'), frame('later frame')]
      guest.mainFrame = { framesInSubtree: frames }
      await expect(read(guest, ownerContents)).resolves.toBe('from the iframe')
      // Nothing beyond the winning frame is read.
      expect(frames[2].executeJavaScript).not.toHaveBeenCalled()
    })

    it.each([
      { frames: () => [frame(''), frame('\t\n')], selection: null, case: 'all frames empty' },
      { frames: () => [frame(() => { throw new Error('frame gone') }), frame('after the failure')], selection: 'after the failure', case: 'a throwing frame before a selection' },
      { frames: () => [frame(() => { throw new Error('frame gone') })], selection: null, case: 'only a throwing frame' },
    ])('$case gives $selection', async ({ frames, selection }) => {
      const { guest, ownerContents } = await createOwnedView()
      guest.mainFrame = { framesInSubtree: frames() }

      await expect(read(guest, ownerContents)).resolves.toBe(selection)
    })

    it('a destroyed guest gives null, and the read goes to the frames, not the page\'s generic executeJavaScript', async () => {
      const { guest, ownerContents } = await createOwnedView()
      vi.spyOn(guest, 'executeJavaScript').mockResolvedValue('never used')
      guest.mainFrame = { framesInSubtree: [frame('live')] }
      await expect(read(guest, ownerContents)).resolves.toBe('live')
      expect(guest.executeJavaScript).not.toHaveBeenCalled()
      guest.isDestroyed.mockReturnValue(true)
      await expect(read(guest, ownerContents)).resolves.toBeNull()
    })
  })
  /** A page search with one committed snapshot and a query that finds its section. */
  async function searchedPage() {
    const { guest, ownerContents } = await createOwnedView()
    const call = (action: unknown, sender: unknown = ownerContents) => h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender }, 'browser-1', guest.id, { op: 'pageSearch', action })
    const ticket = await call({ type: 'begin' })
    await call({ type: 'commit', snapshot: ticket.snapshot, extraction: { empty: false, markdown: '# Pricing\nSeats cost $10.', chars: 25, estimatedTokens: 7 } })
    const result = await call({ type: 'query', snapshot: ticket.snapshot, query: 'pricing' })
    return { guest, call, ticket, section: result.hits[0].section as string, hits: result.hits as unknown[] }
  }

  it('page search finds a committed snapshot\'s section and reads it for the owner window', async () => {
    const { call, section, hits } = await searchedPage()

    expect(hits).toHaveLength(1)
    await expect(call({ type: 'read', section })).resolves.toMatchObject({ markdown: expect.stringContaining('Seats cost $10.') })
  })

  it('page search reads nothing for another window\'s contents', async () => {
    const { call, section } = await searchedPage()

    // BrowserWindow.fromWebContents is faked; the handler must also bind the sender's identity.
    await expect(call({ type: 'read', section }, { id: 999 })).resolves.toBeNull()
  })

  it('page search refuses a section or a snapshot from before a navigation', async () => {
    const { guest, call, ticket, section } = await searchedPage()

    guest.emit('did-start-navigation', {}, guest.getURL(), false, true)

    await expect(call({ type: 'read', section })).resolves.toMatchObject({ error: expect.stringContaining('stale-section') })
    await expect(call({ type: 'commit', snapshot: ticket.snapshot, extraction: { empty: true, reason: 'no-content' } })).resolves.toMatchObject({ error: expect.stringContaining('stale-section') })
  })

  it('page search begins nothing on a closed guest', async () => {
    const { guest, call } = await searchedPage()

    guest.emit('destroyed')

    await expect(call({ type: 'begin' })).resolves.toBeNull()
  })

  it.each(['did-navigate', 'dom-ready', 'did-navigate-in-page'])('retires transitional snapshots on %s', async event => {
    const { guest, ownerContents } = await createOwnedView()
    const call = (action: unknown) => h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender: ownerContents }, 'browser-1', guest.id, { op: 'pageSearch', action })
    const ticket = await call({ type: 'begin' })
    guest.emit(event, {}, guest.getURL(), true)
    await expect(call({ type: 'commit', snapshot: ticket.snapshot, extraction: { empty: true, reason: 'no-content' } })).resolves.toMatchObject({ error: expect.stringContaining('stale-section') })
  })
  it.each([
    ['the main frame', true, 1],
    ['a frame embedded in the page', false, 0],
  ])('an in-page navigation in %s: main frame %s, reported as the page address %s time(s)', async (_label, isMainFrame, times) => {
    const { guest, ownerContents } = await createOwnedView()
    guest.emit('did-navigate-in-page', {}, 'https://frame.example/u.html#check', isMainFrame)
    const reports = ownerContents.send.mock.calls.filter(([, event]: [string, { type: string }]) => event?.type === 'did-navigate-in-page')
    expect(reports).toHaveLength(times)
  })
  it('does not issue a cache ticket for a loading document', async () => {
    const { guest, ownerContents } = await createOwnedView()
    guest.isLoading.mockReturnValue(true)
    await expect(h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender: ownerContents }, 'browser-1', guest.id, { op: 'pageSearch', action: { type: 'begin' } })).resolves.toMatchObject({ error: expect.stringContaining('page-loading') })
  })

})

describe('native browser view store (phase 23 REQ-015, REQ-016, INV-04)', () => {
  function registerOwner(): any {
    const ownerContents = { ...h.emitter(), send: vi.fn<(channel: string, payload: any) => void>(), sendInputEvent: vi.fn<(event: unknown) => void>() }
    h.setOwner({
      ...h.emitter(), id: 7, webContents: ownerContents,
      contentView: { addChildView: () => {}, removeChildView: () => {} },
      getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
      isDestroyed: () => false,
    })
    h.handlers.clear()
    registerBrowserViewHandlers()
    return ownerContents
  }
  const create = (ownerContents: any, request: Record<string, unknown>) =>
    h.handlers.get(BROWSER_VIEW_CREATE)!({ sender: ownerContents }, request)

  /** The events main sent the window of `type`. */
  const sentOf = (ownerContents: any, type: string) => ownerContents.send.mock.calls
    .filter(([channel, event]: [string, { type: string }]) => channel === BROWSER_VIEW_EVENT && event.type === type)
    .map(([, event]: [string, unknown]) => event)

  it('retries on the same remote guest without opening another store or taking focus', async () => {
    const sender = registerOwner()
    const panelId = 'browser-9'
    const url = 'https://example.org/'
    await create(sender, { panelId, partition: 'persist:browser-shared', workspaceId: 'ws-remote', jar: 'research' })
    const guest = h.guests.at(-1)
    vi.useFakeTimers()
    try {
      await h.handlers.get(BROWSER_VIEW_COMMAND)!({ sender }, panelId, guest.id, { op: 'loadURL', url, restoring: true })
      guest.emit('did-start-navigation', {}, url, false, true)
      guest.emit('did-fail-load', {}, -7, 'ERR_TIMED_OUT', url, true)
      vi.advanceTimersByTime(2000)
      expect(guest.reload).toHaveBeenCalledExactlyOnceWith()
      expect(guest.focus).not.toHaveBeenCalled()
      expect(h.partitions).toStrictEqual(['persist:browser-remote-research-srv'])
      guest.emit('destroyed')
    } finally { vi.useRealTimers() }
  })

  // Requirement: REQ-015, REQ-017: When a browser panel of a remote workspace is made, main shall open it in that server's store whatever partition the renderer sent, and a local workspace's panel shall keep its own store; a remote panel's page icon shall reach the window only as data fetched through its own store; when main refuses the store, no view shall be made.
  describe('T-U-23.1.31 a remote workspace\'s panel uses its server\'s store', () => {
    it('a remote workspace\'s panel opens in its server\'s store, whatever partition the renderer sent; a local one keeps its own', async () => {
      const ownerContents = registerOwner()

      await create(ownerContents, { panelId: 'browser-9', partition: 'persist:browser-proxy-abc', workspaceId: 'ws-remote', jar: 'research' })
      await create(ownerContents, { panelId: 'browser-1', partition: 'persist:browser-shared', workspaceId: 'ws-local' })

      expect(h.partitions).toStrictEqual(['persist:browser-remote-research-srv', 'persist:browser-shared'])
    })

    it('the window\'s own report of the panel\'s workspace counts too, so the renderer cannot talk main out of a remote store', async () => {
      const ownerContents = registerOwner()
      reportPanels({ panelId: 'browser-2', workspaceId: 'ws-remote' })

      await create(ownerContents, { panelId: 'browser-2', partition: 'persist:browser-shared', workspaceId: 'ws-local' })

      expect(h.partitions).toStrictEqual(['persist:browser-remote-srv'])
    })

    it('a remote panel\'s page icon is fetched through its own store and handed over as a data URL; the icon\'s URL never reaches the window (INV-03)', async () => {
      const ownerContents = registerOwner()
      await create(ownerContents, { panelId: 'browser-9', partition: 'persist:browser-shared', workspaceId: 'ws-remote' })
      const guest = h.guests.at(-1)
      guest.getURL.mockReturnValue('https://intranet.example/')
      const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
      vi.spyOn(guest.session, 'fetch').mockImplementation(async () => ({ ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => png.buffer }))

      guest.emit('page-favicon-updated', {}, ['https://intranet.example/favicon.png'])

      await vi.waitFor(() => expect(sentOf(ownerContents, 'page-favicon-updated')).toHaveLength(1))
      expect(guest.session.fetch).toHaveBeenCalledExactlyOnceWith('https://intranet.example/favicon.png', expect.anything())
      expect(sentOf(ownerContents, 'page-favicon-updated')[0].favicons).toStrictEqual([`data:image/png;base64,${Buffer.from(png).toString('base64')}`])
    })

    it('a remote panel\'s icon fetched after the page moved on is dropped', async () => {
      const ownerContents = registerOwner()
      await create(ownerContents, { panelId: 'browser-9', partition: 'persist:browser-shared', workspaceId: 'ws-remote' })
      const guest = h.guests.at(-1)
      guest.getURL.mockReturnValue('https://intranet.example/')
      const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
      let arrive = (): void => {}
      vi.spyOn(guest.session, 'fetch').mockReturnValue(new Promise((resolve) => {
        arrive = () => resolve({ ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => png.buffer })
      }))

      guest.emit('page-favicon-updated', {}, ['https://intranet.example/favicon.png'])
      guest.getURL.mockReturnValue('https://intranet.example/next')
      arrive()
      for (let i = 0; i < 5; i++) await new Promise<void>(resolve => setImmediate(resolve))
      expect(sentOf(ownerContents, 'page-favicon-updated')).toHaveLength(0)

      // Positive control: the new page's own icon still arrives.
      guest.emit('page-favicon-updated', {}, ['https://intranet.example/next.png'])
      arrive()
      await vi.waitFor(() => expect(sentOf(ownerContents, 'page-favicon-updated')).toHaveLength(1))
    })

    it('a remote panel\'s icon that cannot be fetched shows no icon, and its URL is still never sent', async () => {
      const ownerContents = registerOwner()
      await create(ownerContents, { panelId: 'browser-9', partition: 'persist:browser-shared', workspaceId: 'ws-remote' })
      const guest = h.guests.at(-1)
      guest.getURL.mockReturnValue('https://intranet.example/')
      vi.spyOn(guest.session, 'fetch').mockRejectedValue(new Error('ERR_SOCKS_CONNECTION_FAILED'))

      guest.emit('page-favicon-updated', {}, ['https://intranet.example/other.ico'])

      await vi.waitFor(() => expect(sentOf(ownerContents, 'page-favicon-updated')).toHaveLength(1))
      expect(sentOf(ownerContents, 'page-favicon-updated')[0].favicons).toStrictEqual([])
      expect(JSON.stringify(ownerContents.send.mock.calls)).not.toContain('intranet.example/')
    })

    it('a local panel\'s page icon is passed on as before, with no fetch by main', async () => {
      const ownerContents = registerOwner()
      await create(ownerContents, { panelId: 'browser-1', partition: 'persist:browser-shared', workspaceId: 'ws-local' })
      const guest = h.guests.at(-1)
      vi.spyOn(guest.session, 'fetch')

      guest.emit('page-favicon-updated', {}, ['https://example.com/favicon.ico'])

      expect(sentOf(ownerContents, 'page-favicon-updated')).toStrictEqual([expect.objectContaining({ favicons: ['https://example.com/favicon.ico'] })])
      expect(guest.session.fetch).not.toHaveBeenCalled()
    })

    it('when main refuses the store no view is made', async () => {
      const ownerContents = registerOwner()
      const views = h.views.length

      await expect(create(ownerContents, { panelId: 'browser-9', partition: 'persist:browser-shared', workspaceId: 'ws-half' })).resolves.toBeNull()
      expect(h.views).toHaveLength(views)
      expect(h.partitions).toStrictEqual([])
    })
  })

  // Requirement: REQ-015: When a panel moves by a cross-window drop from a remote workspace into a local one, it shall open in the local store: only the receiving window's report of the panel counts.
  it('T-U-23.1.47 a panel moved from a remote workspace into a local one in another window opens in the local store: the window it left still reports the remote workspace, but only the receiving window\'s report is consulted', async () => {
    const ownerContents = registerOwner()
    // A cross-window drop (App.tsx's remote-drop handler) adds the panel to the receiving window's
    // selected workspace. The source dock window (id 12) last reported it in the remote
    // workspace; the receiving window (7) never has.
    h.windows.add(12)
    setWindowPanels(12, [{ panelId: 'browser-moved', type: 'browser', title: 'Browser', workspaceId: 'ws-remote' }])

    await create(ownerContents, { panelId: 'browser-moved', partition: 'persist:browser-shared', workspaceId: 'ws-local' })
    // Moved back into the remote workspace (by this window), it takes the server's store again.
    await create(ownerContents, { panelId: 'browser-moved', partition: 'persist:browser-shared', workspaceId: 'ws-remote' })

    expect(h.partitions).toStrictEqual(['persist:browser-shared', 'persist:browser-remote-srv'])
  })

  it('a remote panel\'s failed load says when the server program lacks the browser route; a local panel\'s never does', async () => {
    const ownerContents = registerOwner()
    await create(ownerContents, { panelId: 'browser-9', partition: 'persist:browser-shared', workspaceId: 'ws-remote' })
    const remote = h.guests.at(-1)
    await create(ownerContents, { panelId: 'browser-1', partition: 'persist:browser-shared', workspaceId: 'ws-local' })
    const local = h.guests.at(-1)

    h.storesNeedingUpdate.add('persist:browser-remote-srv')
    h.storesNeedingUpdate.add('persist:browser-shared')
    remote.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://a.example/', true)
    local.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://a.example/', true)
    h.storesNeedingUpdate.clear()
    remote.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://a.example/', true)

    const failed = sentOf(ownerContents, 'did-fail-load')
    expect(failed.map((event: { serverNeedsUpdate?: boolean }) => event.serverNeedsUpdate)).toStrictEqual([true, undefined, undefined])
  })
})
