// Browser page cleanup — main closes a panel's browser page itself when the panel or its workspace goes
// Test Plan: always-on-server §4.4.1
// A page made again for the same panel replaces the earlier one (BUG-12), so switching away and
// back can't pile pages up.
//
// The window panel list, the closed-workspace signal and the page ownership registry are the real
// modules. Faked: Electron (each window and page is a small object whose page records being
// closed), the window registry (every window is a main window), the guest-session hardening
// (`../webSecurity`, which only configures Electron sessions), and the browser route
// (`../browserRoute`, which picks the store and the route through a server; here it can be held
// back to finish a request late).
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (...args: unknown[]) => unknown
interface Guest { id: number, isDestroyed: () => boolean }
interface Window { id: number, webContents: { __owner?: Window } }

const electron = vi.hoisted(() => {
  const handlers = new Map<string, Listener>()
  const guests: Guest[] = []
  let nextId = 500
  function emitter() {
    return { on: () => {}, once: () => {}, off: () => {}, removeListener: () => {} }
  }
  function guest() {
    let destroyed = false
    const contents = {
      ...emitter(),
      id: nextId++,
      session: {},
      getURL: () => 'about:blank',
      getTitle: () => '',
      isLoading: () => false,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      isDestroyed: () => destroyed,
      close: () => { destroyed = true },
    }
    guests.push(contents)
    return contents
  }
  return { handlers, guests, emitter, guest }
})
/** When set, the next route lookup waits for it: a create that finishes late. */
const route = vi.hoisted(() => ({ gate: null as Promise<void> | null }))

vi.mock(import('electron'), () => ({
  BrowserWindow: { fromWebContents: (sender: { __owner?: unknown }) => sender.__owner ?? null },
  ipcMain: { handle: (channel: string, handler: Listener) => { electron.handlers.set(channel, handler) }, on: () => {} },
  session: { fromPartition: () => ({ on: () => {} }) },
  webContents: { getFocusedWebContents: () => null },
  WebContentsView: class {
    webContents = electron.guest()
    setBackgroundColor = () => {}
    setVisible = () => {}
    setBounds = () => {}
  },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({
  getWindowType: () => 'main',
  getWindow: (id: number) => ({ id }),
  broadcastToAll: () => {},
  sendToWindow: () => {},
  focusWindow: () => {},
  onWindowClosed: () => () => {},
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../webSecurity'), () => ({
  configureBrowserGuestSession: () => {},
  getBrowserGuestPreloadPath: () => '/tmp/preload.js',
  installBrowserGuestContents: () => {},
}) as unknown as typeof import('../webSecurity'))
vi.mock(import('../browserRoute'), () => ({
  browserStoreFor: async (request: { partition: string }) => {
    const gate = route.gate
    route.gate = null
    if (gate) await gate
    return request.partition
  },
  browserRouteNeedsServerUpdate: () => false,
}) as unknown as typeof import('../browserRoute'))

const { BROWSER_VIEW_CREATE } = await import('../../shared/ipc-channels')

function windowWithId(id: number): Window {
  const webContents: Record<string, unknown> = { ...electron.emitter(), isDestroyed: () => false, send: () => {} }
  const owner = {
    ...electron.emitter(),
    id,
    webContents,
    contentView: { addChildView: () => {}, removeChildView: () => {} },
    isDestroyed: () => false,
  }
  webContents.__owner = owner
  return owner as Window
}

const live = () => electron.guests.filter(guest => !guest.isDestroyed())

// Requirement: REQ-015: When a browser panel or its workspace closes, main shall close the panel's page in that window itself, without a renderer call, and a page made again for the same panel in the same window shall replace the earlier one.
describe('T-U-23.2.15 main cleans up browser pages without a renderer call', () => {
  let notifyWorkspaceClosed: (workspaceId: string) => void
  let setWindowPanels: typeof import('../windowPanels').setWindowPanels
  let removeWindowPanel: typeof import('../windowPanels').removeWindowPanel
  let mainWindow: Window
  /** Each window's last report: the panels it shows. */
  let reports: Map<number, Array<{ panelId: string, workspaceId: string }>>

  function report(windowId: number, panels: Array<{ panelId: string, workspaceId: string }>): void {
    reports.set(windowId, panels)
    setWindowPanels(windowId, panels.map(panel => ({ ...panel, type: 'browser', title: panel.panelId })))
  }

  /** Ask for a page without the window's report naming the panel yet. */
  function create(panelId: string, workspaceId: string, owner = mainWindow) {
    return electron.handlers.get(BROWSER_VIEW_CREATE)!({ sender: owner.webContents }, { panelId, partition: 'persist:browser', workspaceId }) as Promise<{ webContentsId: number }>
  }

  /** The window reports the panel, then asks for its page. */
  async function openPage(panelId: string, workspaceId: string, owner = mainWindow) {
    const shown = reports.get(owner.id) ?? []
    if (!shown.some(panel => panel.panelId === panelId)) report(owner.id, [...shown, { panelId, workspaceId }])
    return create(panelId, workspaceId, owner)
  }

  function closePanel(panelId: string, owner = mainWindow): void {
    report(owner.id, (reports.get(owner.id) ?? []).filter(panel => panel.panelId !== panelId))
  }

  beforeEach(async () => {
    vi.resetModules()
    electron.handlers.clear()
    electron.guests.length = 0
    route.gate = null
    reports = new Map()
    mainWindow = windowWithId(7)
    const views = await import('./browserViews')
    views.registerBrowserViewHandlers()
    ;({ notifyWorkspaceClosed } = await import('../workspaceClosed'))
    ;({ setWindowPanels, removeWindowPanel } = await import('../windowPanels'))
  })

  it('closes a closed panel\'s page in main, and only that page', async () => {
    await openPage('browser-a', 'ws-1')
    await openPage('browser-b', 'ws-1')

    closePanel('browser-a')

    expect(electron.guests.map(guest => guest.isDestroyed())).toStrictEqual([true, false])
  })

  it('closes a closed panel\'s page when the panel is dropped before the window\'s next report', async () => {
    await openPage('browser-a', 'ws-1')
    await openPage('browser-b', 'ws-1')

    removeWindowPanel('browser-a')

    expect(electron.guests.map(guest => guest.isDestroyed())).toStrictEqual([true, false])
  })

  it('closes a page whose panel closed before any report named it, when the window\'s next report lacks it, in that window only', async () => {
    const detached = windowWithId(9)
    await create('browser-a', 'ws-1')
    await create('browser-b', 'ws-1')
    await create('browser-a', 'ws-1', detached)

    report(7, [{ panelId: 'browser-b', workspaceId: 'ws-1' }])
    report(9, [{ panelId: 'browser-a', workspaceId: 'ws-1' }])

    expect(electron.guests.map(guest => guest.isDestroyed())).toStrictEqual([true, false, false])
  })

  it('keeps the page another window made for a panel that leaves one window', async () => {
    const detached = windowWithId(9)
    await openPage('browser-a', 'ws-1')
    await openPage('browser-a', 'ws-1', detached)

    closePanel('browser-a')

    expect(electron.guests.map(guest => guest.isDestroyed())).toStrictEqual([true, false])
  })

  it('closes a closed workspace\'s pages and leaves another workspace\'s', async () => {
    await openPage('browser-a', 'ws-1')
    await openPage('browser-b', 'ws-1')
    await openPage('browser-c', 'ws-2')

    notifyWorkspaceClosed('ws-1')

    expect(live().map(guest => guest.id)).toStrictEqual([electron.guests[2].id])
  })

  it('closes a closed workspace\'s page in a detached window too', async () => {
    const detached = windowWithId(9)
    await openPage('browser-a', 'ws-1')
    await openPage('browser-d', 'ws-1', detached)

    notifyWorkspaceClosed('ws-1')

    expect(live()).toStrictEqual([])
  })

  it('leaves two live pages after ten switches away and back with no renderer close', async () => {
    await openPage('browser-a', 'ws-1')
    await openPage('browser-b', 'ws-1')

    // The panels remount on each return; the renderer never closed their old pages.
    for (let i = 0; i < 10; i++) {
      await openPage('browser-a', 'ws-1')
      await openPage('browser-b', 'ws-1')
    }

    expect(electron.guests).toHaveLength(22)
    expect(live()).toStrictEqual(electron.guests.slice(-2))
  })

  it('keeps the same panel\'s page in another window', async () => {
    const detached = windowWithId(9)
    await openPage('browser-a', 'ws-1')
    await openPage('browser-a', 'ws-1', detached)

    expect(live()).toHaveLength(2)
  })

  it('keeps only the page requested later when an earlier request for the panel finishes last', async () => {
    let releaseFirst!: () => void
    route.gate = new Promise<void>(resolve => { releaseFirst = resolve })
    report(7, [{ panelId: 'browser-a', workspaceId: 'ws-1' }])
    const earlier = create('browser-a', 'ws-1')
    const later = await create('browser-a', 'ws-1')

    releaseFirst()
    const stale = await earlier

    // The earlier request is the stale one: the later page is the panel's only one, and the
    // earlier request gets no page.
    expect(live().map(guest => guest.id)).toStrictEqual([later.webContentsId])
    expect(stale).toBeNull()
  })

  it('keeps a late page when the request made after it was for another panel', async () => {
    let releaseFirst!: () => void
    route.gate = new Promise<void>(resolve => { releaseFirst = resolve })
    report(7, [{ panelId: 'browser-a', workspaceId: 'ws-1' }, { panelId: 'browser-b', workspaceId: 'ws-1' }])
    const earlier = create('browser-a', 'ws-1')
    await create('browser-b', 'ws-1')

    releaseFirst()
    await expect(earlier).resolves.not.toBeNull()

    expect(live()).toHaveLength(2)
  })

  it('keeps a late page when the request made after it was for the same panel in another window', async () => {
    const detached = windowWithId(9)
    let releaseFirst!: () => void
    route.gate = new Promise<void>(resolve => { releaseFirst = resolve })
    report(7, [{ panelId: 'browser-a', workspaceId: 'ws-1' }])
    report(9, [{ panelId: 'browser-a', workspaceId: 'ws-1' }])
    const earlier = create('browser-a', 'ws-1')
    await create('browser-a', 'ws-1', detached)

    releaseFirst()
    await expect(earlier).resolves.not.toBeNull()

    expect(live()).toHaveLength(2)
  })

  it('changes nothing when a panel or workspace with no page closes', async () => {
    await openPage('browser-a', 'ws-1')
    report(7, [...reports.get(7)!, { panelId: 'editor-1', workspaceId: 'ws-1' }])

    closePanel('editor-1')
    notifyWorkspaceClosed('ws-unknown')

    expect(live()).toHaveLength(1)
  })

  it('keeps another window\'s page for a panel dropped before that window reported it', async () => {
    const detached = windowWithId(9)
    await openPage('browser-a', 'ws-1')
    await create('browser-a', 'ws-1', detached)

    removeWindowPanel('browser-a')

    expect(electron.guests.map(guest => guest.isDestroyed())).toStrictEqual([true, false])
  })
})
