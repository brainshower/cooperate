// PDF Thumbnails Test Plan §4.2 — main's side of a PDF panel's page window
// (Spec §6.2.2 REQ-010, §6.2.4 REQ-012, §6.2.6 REQ-014; INV-08).
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => {
  const electron = {
    app: { on: vi.fn() },
    BrowserWindow: { fromWebContents: vi.fn() },
    ipcMain: { handle: vi.fn() },
    screen: { on: vi.fn(), getAllDisplays: vi.fn(() => []), getDisplayMatching: vi.fn(() => ({ id: 1 })) },
  }
  return { ...electron, default: electron }
})
const registry = vi.hoisted(() => ({ types: new Map<number, string>() }))
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: vi.fn(), getWindowType: (id: number) => registry.types.get(id), listWindows: vi.fn(() => []),
  onMainWindowFocused: vi.fn(), onWindowRegistered: vi.fn(), registerWindow: vi.fn(), sendToWindow: vi.fn(),
  setWindowOwner: vi.fn(), windowFromEvent: vi.fn(),
}))
vi.mock('../perf/perfMonitor', () => ({ PERF_ENABLED: false, countIpc: () => {} }))

const { pdfPagesOpenDecision, PdfPagesTracker, installPdfPagesWindows, adoptPdfPagesWindow, routePdfPagesZoom } = await import('./pdfPagesWindow')
const windowRegistry = await import('../windowRegistry')
const { navigatorOpenGeneration, navigatorWindowOptions } = await import('./navigatorWindow')
const { holdOpenerAwake } = await import('./openerAwake')

const BLANK = 'about:blank'
const FRAME = 'cate-pdf-pages:panel-1'

describe('pdfPagesOpenDecision (INV-08, REQ-010)', () => {
  it('T-U-013 allows about:blank cate-pdf-pages:<id> from a main or dock window; denies other names, URLs and openers; the Navigator rule is unchanged', () => {
    for (const opener of ['main', 'dock']) {
      const decision = pdfPagesOpenDecision(opener, { url: BLANK, frameName: FRAME }, true)
      expect(decision.action).toBe('allow')
      expect(decision).toMatchObject({ outlivesOpener: false, overrideBrowserWindowOptions: { show: false, minWidth: 420, minHeight: 240 } })
    }
    expect(pdfPagesOpenDecision('navigator', { url: BLANK, frameName: FRAME }, true).action).toBe('deny')
    expect(pdfPagesOpenDecision('pdf-pages', { url: BLANK, frameName: FRAME }, true).action).toBe('deny')
    expect(pdfPagesOpenDecision(undefined, { url: BLANK, frameName: FRAME }, true).action).toBe('deny')
    expect(pdfPagesOpenDecision('main', { url: 'https://example.com', frameName: FRAME }, true).action).toBe('deny')
    expect(pdfPagesOpenDecision('main', { url: BLANK, frameName: 'cate-pdf-pages:' }, true).action).toBe('deny')
    expect(pdfPagesOpenDecision('main', { url: BLANK, frameName: 'other' }, true).action).toBe('deny')
    // The Navigator gate still allows only its own frame from a main window.
    expect(navigatorOpenGeneration('main', { url: BLANK, frameName: 'cate-navigator-1' })).toBe(1)
    expect(navigatorOpenGeneration('main', { url: BLANK, frameName: FRAME })).toBeUndefined()
    expect(navigatorOpenGeneration('dock', { url: BLANK, frameName: 'cate-navigator-1' })).toBeUndefined()
  })

  it('T-U-021 the window takes the Navigator\'s chrome: macOS hiddenInset with the traffic lights at 12,11; elsewhere the default frame', () => {
    const mac = pdfPagesOpenDecision('main', { url: BLANK, frameName: FRAME }, true)
    const other = pdfPagesOpenDecision('main', { url: BLANK, frameName: FRAME }, false)
    expect(mac).toMatchObject({ overrideBrowserWindowOptions: { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 12, y: 11 } } })
    expect(other).toMatchObject({ overrideBrowserWindowOptions: { titleBarStyle: 'default' } })
    expect((other as { overrideBrowserWindowOptions: { trafficLightPosition?: unknown } }).overrideBrowserWindowOptions.trafficLightPosition).toBeUndefined()
    const nav = navigatorWindowOptions(true)
    expect((mac as unknown as { overrideBrowserWindowOptions: Record<string, unknown> }).overrideBrowserWindowOptions.titleBarStyle).toBe(nav.titleBarStyle)
  })
})

describe('openerAwake (REQ-010 AC2)', () => {
  it('T-U-014 the opener is unthrottled while any child is open, and throttled again after the last one closes', () => {
    const setBackgroundThrottling = vi.fn()
    const opener = { id: 7, isDestroyed: () => false, webContents: { setBackgroundThrottling } } as never
    const navigator = holdOpenerAwake(opener)
    const pages = holdOpenerAwake(opener)
    expect(setBackgroundThrottling).toHaveBeenLastCalledWith(false)
    navigator()
    expect(setBackgroundThrottling).not.toHaveBeenCalledWith(true)
    navigator() // a second release of the same hold changes nothing
    expect(setBackgroundThrottling).not.toHaveBeenCalledWith(true)
    pages()
    expect(setBackgroundThrottling).toHaveBeenLastCalledWith(true)
  })
})

function tracker() {
  const quit = { committed: false }
  const sent: Array<[number, string, unknown]> = []
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  const t = new PdfPagesTracker({
    send: (opener, channel, payload) => { sent.push([opener, channel, payload]) },
    displayIdFor: () => 42,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
    clearTimer: timer => { (timer as { cleared: boolean }).cleared = true },
    isQuitting: () => quit.committed,
  })
  const fire = () => { for (const timer of timers.splice(0)) if (!timer.cleared) timer.fn() }
  return { t, sent, timers, fire, quit }
}

describe('PdfPagesTracker (REQ-014, REQ-012)', () => {
  it('T-U-015 moves are reported once, 300 ms after the last; a close reports the panel, with quitting during quit', () => {
    const { t, sent, timers, fire, quit } = tracker()
    t.created(10, 1, 'panel-1')
    const bounds = { x: 5, y: 6, width: 700, height: 500 }
    t.moved(10, () => bounds)
    t.moved(10, () => bounds)
    expect(timers.map(timer => timer.ms)).toStrictEqual([300, 300])
    fire()
    expect(sent).toStrictEqual([[1, 'pdfPages:bounds', { panelId: 'panel-1', bounds, displayId: 42 }]])
    // A window that is gone by the time the timer fires reports nothing.
    t.moved(10, () => null)
    fire()
    expect(sent).toHaveLength(1)
    t.closed(10)
    expect(sent[1]).toStrictEqual([1, 'pdfPages:closed', { panelId: 'panel-1', quitting: false }])
    // Unknown windows are ignored.
    t.moved(99, () => bounds); t.closed(99)
    expect(sent).toHaveLength(2)
    t.created(11, 2, 'panel-2')
    quit.committed = true
    t.closed(11)
    expect(sent[2]).toStrictEqual([2, 'pdfPages:closed', { panelId: 'panel-2', quitting: true }])
    // Gaps GAP-024: a quit the user cancelled clears the commit, so a later close docks back again.
    quit.committed = false
    t.created(12, 2, 'panel-3')
    t.closed(12)
    expect(sent[3]).toStrictEqual([2, 'pdfPages:closed', { panelId: 'panel-3', quitting: false }])
  })

  it('T-U-016 ⌘+ / ⌘− in a page window go to its opener as a size step for its panel; other windows are not page windows', () => {
    const { t, sent } = tracker()
    t.created(10, 1, 'panel-1')
    expect(t.zoom(10, 1)).toBe(true)
    expect(t.zoom(10, -1)).toBe(true)
    expect(sent).toStrictEqual([[1, 'pdfPages:zoom', { panelId: 'panel-1', step: 1 }], [1, 'pdfPages:zoom', { panelId: 'panel-1', step: -1 }]])
    expect(t.zoom(1, 1)).toBe(false)
    expect(t.isPagesWindow(10)).toBe(true)
    expect(t.isPagesWindow(1)).toBe(false)
  })
})

describe('menu zoom routing (REQ-012 AC4)', () => {
  it('T-U-016 with a page window focused, the menu\'s zoomIn / zoomOut go to it (and ⌘0 nowhere); with any other window focused they are not taken', () => {
    installPdfPagesWindows()
    const opener = { id: 1, isDestroyed: () => false, webContents: { setBackgroundThrottling: vi.fn() } }
    const child = { id: 10, once: vi.fn(), on: vi.fn(), isDestroyed: () => false, getBounds: () => ({ x: 0, y: 0, width: 1, height: 1 }), destroy: vi.fn() }
    registry.types.set(10, 'pdf-pages')
    registry.types.set(1, 'main')
    adoptPdfPagesWindow(child as never, opener as never, 'cate-pdf-pages:panel-9')
    expect(windowRegistry.registerWindow).toHaveBeenCalledWith(child, 'pdf-pages')
    expect(windowRegistry.setWindowOwner).toHaveBeenCalledWith(10, 1)
    const send = vi.mocked(windowRegistry.sendToWindow)
    send.mockClear()
    expect(routePdfPagesZoom(child as never, 'zoomIn')).toBe(true)
    expect(routePdfPagesZoom(child as never, 'zoomOut')).toBe(true)
    expect(send.mock.calls).toStrictEqual([[1, 'pdfPages:zoom', { panelId: 'panel-9', step: 1 }], [1, 'pdfPages:zoom', { panelId: 'panel-9', step: -1 }]])
    expect(routePdfPagesZoom(child as never, 'zoomReset')).toBe(true)
    expect(routePdfPagesZoom(child as never, 'toggleMinimap')).toBe(false)
    expect(routePdfPagesZoom(opener as never, 'zoomIn')).toBe(false)
    expect(routePdfPagesZoom(undefined, 'zoomIn')).toBe(false)
    expect(send).toHaveBeenCalledTimes(2)
    // A frame name that isn't a page window's is refused at adoption.
    const stray = { ...child, id: 11, destroy: vi.fn() }
    adoptPdfPagesWindow(stray as never, opener as never, 'something-else')
    expect(stray.destroy).toHaveBeenCalled()
  })
})

describe('saved bounds on restore (REQ-014 AC5)', () => {
  it('T-U-020 saved bounds come back only when their display is there and most of the window is on screen; malformed ones never', async () => {
    const electron = await import('electron')
    vi.mocked(electron.screen.getAllDisplays).mockReturnValue([{ id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }] as never)
    vi.mocked(electron.ipcMain.handle).mockClear()
    installPdfPagesWindows()
    const handler = vi.mocked(electron.ipcMain.handle).mock.calls.find(([channel]) => channel === 'pdfPages:restorable')![1] as (e: unknown, saved: unknown) => unknown
    const bounds = { x: 100, y: 100, width: 760, height: 600 }
    expect(handler({}, { bounds, displayId: 1 })).toStrictEqual(bounds)
    expect(handler({}, { bounds })).toStrictEqual(bounds)
    expect(handler({}, { bounds, displayId: 2 })).toBeNull()
    expect(handler({}, { bounds: { x: 1300, y: 800, width: 760, height: 600 }, displayId: 1 })).toBeNull()
    expect(handler({}, { bounds: { x: 'a', y: 0, width: 1, height: 1 } })).toBeNull()
    expect(handler({}, null)).toBeNull()
  })
})

