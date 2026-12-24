// T-U-23.2.11 — Quit and Keep Server Running (Always-On Server REQ-009; Build Spec
// C-7, C-8, C-9). `window-all-closed` and the last window's close keep the app while
// it serves a joined screen or is in keep-running mode, and quit otherwise (AC5);
// the second quit closes only the windows (AC2); the windowless item's menu.
// Test Plan: always-on-server §4.2.4
import { beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({
  sent: [] as Array<[number, string]>,
  ipcListeners: new Map<string, () => void>(),
  requestId: 0,
  closed: [] as number[],
  windows: [] as Array<{ id: number; type: string }>,
  registered: [] as Array<(win: unknown, type: string) => void>,
}))

vi.mock('electron', () => {
  const e = {
    app: { on: () => {}, quit: vi.fn(), focus: () => {} },
    BrowserWindow: {
      getAllWindows: () => env.windows.map(win => ({ id: win.id, isDestroyed: () => false, close: () => env.closed.push(win.id) })),
    },
    ipcMain: {
      on: (channel: string, fn: (event: { id: number }, requestId: number) => void) =>
        env.ipcListeners.set(channel, () => fn({ id: 1 }, env.requestId)),
      removeListener: (channel: string) => env.ipcListeners.delete(channel),
    },
    Menu: {}, Tray: class {}, nativeImage: {}, screen: {},
  }
  return { ...e, default: e }
})
vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../dockWindowFlush', () => ({ flushDockWindowsBeforeQuit: () => Promise.resolve() }))
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: () => {
    const main = env.windows.find(win => win.type === 'main')
    return main ? { id: main.id, isDestroyed: () => false } : undefined
  },
  getWindowType: (id: number) => env.windows.find(win => win.id === id)?.type,
  listDockWindowIds: () => [],
  listWindows: () => env.windows,
  getWindow: () => ({ webContents: { isLoadingMainFrame: () => false } }),
  sendToWindow: (id: number, channel: string, requestId: number) => {
    env.sent.push([id, channel])
    env.requestId = requestId
  },
  windowFromEvent: (event: { id: number }) => event,
  onWindowClosed: () => {},
  onWindowRegistered: (fn: (win: unknown, type: string) => void) => { env.registered.push(fn) },
}))
vi.mock('./mainWindowOpen', () => ({ openMainWindow: vi.fn() }))
vi.mock('./quitConfirm', () => ({ isQuitCommitted: () => false }))

const keepRunning = await import('./keepRunning')
const serveState = await import('../serve/serveState')
const serveSwitch = await import('../serve/serveSwitch')
const { installServerTray, serverTrayMenu, serverTrayWorkLine } = await import('../serve/serverTray')

beforeEach(() => {
  keepRunning.resetKeepRunningForTests()
  serveState.resetServeStateForTests()
  env.sent = []
  env.ipcListeners.clear()
  env.closed = []
  env.windows = [{ id: 1, type: 'main' }]
})

const allClosed = () => keepRunning.decideAllWindowsClosed({ keepAppWithoutWindows: serveState.keepAppWithoutWindows() })

describe('T-U-23.2.11 closing the last window (AC5)', () => {
  it('quits as today when the app neither serves a joined screen nor is in keep-running mode', () => {
    expect(allClosed()).toBe('quit')
    expect(keepRunning.decideLastMainWindowClose({ quitCommitted: false, closingToKeepRunning: false, keepAppWithoutWindows: serveState.keepAppWithoutWindows() })).toBe('quit')
  })

  it('keeps the app while it serves a joined screen, and quits again once none is served', () => {
    serveState.setServedScreenCount(1)
    expect(allClosed()).toBe('keep')
    expect(keepRunning.decideLastMainWindowClose({ quitCommitted: false, closingToKeepRunning: false, keepAppWithoutWindows: serveState.keepAppWithoutWindows() })).toBe('keep-running')
    serveState.setServedScreenCount(0)
    expect(allClosed()).toBe('quit')
  })

  it('keeps the app in keep-running mode', () => {
    serveState.enterKeepRunningMode()
    expect(allClosed()).toBe('keep')
    serveState.leaveKeepRunningMode()
    expect(allClosed()).toBe('quit')
  })

  it('lets the windows go during a committed quit and during the keep-running close itself', () => {
    for (const keep of [false, true]) {
      expect(keepRunning.decideLastMainWindowClose({ quitCommitted: true, closingToKeepRunning: false, keepAppWithoutWindows: keep })).toBe('proceed')
      expect(keepRunning.decideLastMainWindowClose({ quitCommitted: false, closingToKeepRunning: true, keepAppWithoutWindows: keep })).toBe('proceed')
    }
  })
})

describe('T-U-23.2.11 Quit and Keep Server Running (AC2)', () => {
  it('runs the step before closing first, then enters keep-running mode, saves the session and closes the windows', async () => {
    const order: string[] = []
    keepRunning.setKeepRunningSteps({
      beforeWindowsClose: async () => { order.push(`offer:${serveState.inKeepRunningMode()}`) },
      saveSession: async () => { order.push(`save:${serveState.inKeepRunningMode()}`) },
      closeWindows: () => { order.push(`close:${keepRunning.closingToKeepRunning()}`) },
    })
    await keepRunning.quitKeepRunning()
    expect(order).toStrictEqual(['offer:false', 'save:true', 'close:true'])
    // The app now outlives its windows.
    expect(allClosed()).toBe('keep')
  })

  it('a second request while the windows are closing does nothing more', async () => {
    const closeWindows = vi.fn()
    keepRunning.setKeepRunningSteps({ saveSession: async () => {}, closeWindows })
    await keepRunning.quitKeepRunning()
    await keepRunning.quitKeepRunning()
    await keepRunning.closeWindowsKeepRunning()
    expect(closeWindows).toHaveBeenCalledOnce()
    // A window opening again (or all of them closing) ends that close.
    keepRunning.endKeepRunningClose()
    await keepRunning.closeWindowsKeepRunning()
    expect(closeWindows).toHaveBeenCalledTimes(2)
  })

  it('closing the last window while kept running closes the windows without the sleep offer', async () => {
    const beforeWindowsClose = vi.fn(async () => {})
    const closeWindows = vi.fn()
    keepRunning.setKeepRunningSteps({ beforeWindowsClose, saveSession: async () => {}, closeWindows })
    await keepRunning.closeWindowsKeepRunning()
    expect(beforeWindowsClose).not.toHaveBeenCalled()
    expect(closeWindows).toHaveBeenCalledOnce()
  })

  it('a failed session save still closes the windows', async () => {
    const closeWindows = vi.fn()
    keepRunning.setKeepRunningSteps({ saveSession: async () => { throw new Error('renderer gone') }, closeWindows })
    await keepRunning.quitKeepRunning()
    expect(closeWindows).toHaveBeenCalledOnce()
  })

  it('by default asks the main window to save its session and closes every window once it has, main last', async () => {
    env.windows = [{ id: 1, type: 'main' }, { id: 2, type: 'dock' }]
    const done = keepRunning.quitKeepRunning()
    await vi.waitFor(() => expect(env.sent).toStrictEqual([[1, 'session:flushSave']]))
    expect(env.closed).toStrictEqual([])
    env.ipcListeners.get('session:flushSaveDone')!()
    await done
    expect(env.closed).toStrictEqual([2, 1])
  })

  it('by default closes the windows after a bounded wait when the renderer never answers', async () => {
    vi.useFakeTimers()
    try {
      const done = keepRunning.quitKeepRunning()
      await vi.waitFor(() => expect(env.sent).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(1600)
      await done
      expect(env.closed).toStrictEqual([1])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('T-U-23.2.11 the windowless item (AC3, AC4; Build Spec C-9)', () => {
  it('lists the heading, the work line, Open and Quit in that order', () => {
    const items = serverTrayMenu({ chats: 0, terminals: 0 }).filter(item => !item.separator)
    expect(items.map(item => item.id)).toStrictEqual(['heading', 'work', 'server-tray-open', 'server-tray-quit'])
    expect(items.map(item => item.enabled)).toStrictEqual([false, false, true, true])
    expect(items[2].label).toMatch(/^Open /)
    expect(items[3].label).toMatch(/^Quit /)
  })

  it('the work line says what runs', () => {
    expect(serverTrayWorkLine({ chats: 0, terminals: 0 })).toBe('Nothing running')
    expect(serverTrayWorkLine({ chats: 2, terminals: 1 })).toBe('2 agent chats and 1 terminal running')
    expect(serverTrayWorkLine({ chats: 1, terminals: 0 })).toBe('1 agent chat running')
    expect(serverTrayWorkLine({ chats: 0, terminals: 3 })).toBe('3 terminals running')
  })
})

describe('T-U-23.2.26 a window opened again ends keep-running mode (AC6)', () => {
  const opened = (type: string) => { for (const fn of env.registered) fn({}, type) }

  it('opening a main window (icon, second launch, Open) ends keep-running mode, and closing it then quits', () => {
    env.registered = []
    installServerTray()
    serveState.enterKeepRunningMode()
    env.windows = []
    expect(allClosed()).toBe('keep')
    env.windows = [{ id: 3, type: 'main' }]
    opened('main')
    expect(serveState.inKeepRunningMode()).toBe(false)
    expect(allClosed()).toBe('quit')
    expect(keepRunning.decideLastMainWindowClose({ quitCommitted: false, closingToKeepRunning: false, keepAppWithoutWindows: serveState.keepAppWithoutWindows() })).toBe('quit')
  })

  it('a dock window opening leaves keep-running mode on', () => {
    env.registered = []
    installServerTray()
    serveState.enterKeepRunningMode()
    opened('dock')
    expect(serveState.inKeepRunningMode()).toBe(true)
  })

  it('with a screen joined, closing the reopened window still keeps the app', () => {
    serveState.enterKeepRunningMode()
    serveState.setServedScreenCount(1)
    serveState.mainWindowOpened()
    expect(serveState.inKeepRunningMode()).toBe(false)
    expect(allClosed()).toBe('keep')
    serveState.setServedScreenCount(0)
    expect(allClosed()).toBe('quit')
  })

  it('opening a window when not kept running changes nothing', () => {
    const listener = vi.fn()
    serveState.onServeStateChange(listener)
    serveState.mainWindowOpened()
    expect(listener).not.toHaveBeenCalled()
    expect(allClosed()).toBe('quit')
  })
})

// T-U-23.2.30 — while "Let other computers connect" is off, Quit and Keep Server
// Running is not offered and closing the last window quits (REQ-009 AC8).
describe('T-U-23.2.30 the server switch off: no second quit (AC8)', () => {
  beforeEach(() => serveSwitch.resetServeSwitchForTests())

  it('is offered only while the switch is on (and, on the confirm, only with a window open)', () => {
    expect(keepRunning.keepRunningOffered({ servingOn: true })).toBe(true)
    expect(keepRunning.keepRunningOffered({ servingOn: true, windowsOpen: true })).toBe(true)
    expect(keepRunning.keepRunningOffered({ servingOn: true, windowsOpen: false })).toBe(false)
    expect(keepRunning.keepRunningOffered({ servingOn: false })).toBe(false)
    expect(keepRunning.keepRunningOffered({ servingOn: false, windowsOpen: true })).toBe(false)
  })

  it('off: a stale request closes nothing and enters no keep-running mode; closing the last window quits even with a screen counted', async () => {
    serveSwitch.setServeSwitchReader(() => false)
    const closeWindows = vi.fn()
    const beforeWindowsClose = vi.fn(async () => {})
    keepRunning.setKeepRunningSteps({ beforeWindowsClose, saveSession: async () => {}, closeWindows })
    await keepRunning.quitKeepRunning()
    expect(beforeWindowsClose).not.toHaveBeenCalled()
    expect(closeWindows).not.toHaveBeenCalled()
    expect(serveState.inKeepRunningMode()).toBe(false)
    serveState.setServedScreenCount(1)
    expect(allClosed()).toBe('quit')
    expect(keepRunning.decideLastMainWindowClose({ quitCommitted: false, closingToKeepRunning: false, keepAppWithoutWindows: serveState.keepAppWithoutWindows() })).toBe('quit')
  })

  it('turned on again: both are back', async () => {
    let on = false
    serveSwitch.setServeSwitchReader(() => on)
    on = true
    const closeWindows = vi.fn()
    keepRunning.setKeepRunningSteps({ saveSession: async () => {}, closeWindows })
    await keepRunning.quitKeepRunning()
    expect(closeWindows).toHaveBeenCalledOnce()
    expect(allClosed()).toBe('keep')
  })
})
