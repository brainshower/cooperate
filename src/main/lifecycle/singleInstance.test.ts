// T-U-23.2.02 — one copy per profile (Always-On Server REQ-002 AC2, AC3).
// A second launch hands over and exits; `second-instance` opens the running copy's
// window (a new one when it runs with none, the existing one otherwise).
// Test Plan: always-on-server §4.1.2
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const windows = vi.hoisted(() => ({
  list: [] as Array<{ id: number; type: string; isDestroyed: () => boolean }>,
  created: [] as number[],
  focused: [] as number[],
}))

vi.mock('electron', () => {
  const e = { app: { focus: vi.fn() }, BrowserWindow: {}, screen: {} }
  return { ...e, default: e }
})
vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../windows/windowFactory', () => ({
  createWindow: () => {
    const win = { id: 100 + windows.created.length, type: 'main', isDestroyed: () => false, once: () => {}, webContents: { once: () => {} } }
    windows.created.push(win.id)
    windows.list.push(win)
    return win
  },
}))
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: () => windows.list.find(win => win.type === 'main'),
  getWindowType: (id: number) => windows.list.find(win => win.id === id)?.type,
  listWindows: () => windows.list,
  focusWindow: (win: { id: number }) => windows.focused.push(win.id),
}))
vi.mock('./openPath', () => ({ setMainWindowReady: () => {}, flushPendingOpenPaths: () => {} }))

const { holdSingleInstanceLock, registerSecondInstance } = await import('./singleInstance')
const { openMainWindow } = await import('./mainWindowOpen')

function fakeApp(ready: boolean) {
  const handlers = new Map<string, (event?: unknown, argv?: string[]) => void>()
  let resolveReady!: () => void
  const whenReady = new Promise<void>(resolve => { resolveReady = resolve })
  return {
    handlers,
    ready: () => resolveReady(),
    app: { on: (event: string, listener: (event: unknown, argv: string[]) => void) => handlers.set(event, listener as (event?: unknown, argv?: string[]) => void), isReady: () => ready, whenReady: () => whenReady },
  }
}

beforeEach(() => {
  windows.list = []
  windows.created = []
  windows.focused = []
})

describe('T-U-23.2.02 single instance', () => {
  it('the first launch holds the lock; a second launch is told it does not and must exit', () => {
    expect(holdSingleInstanceLock({ requestSingleInstanceLock: () => true })).toBe(true)
    expect(holdSingleInstanceLock({ requestSingleInstanceLock: () => false })).toBe(false)
  })

  it('a second launch opens the running copy\'s window when it has none', () => {
    const { app, handlers } = fakeApp(true)
    registerSecondInstance(app, openMainWindow)
    handlers.get('second-instance')!()
    expect(windows.created).toHaveLength(1)
  })

  it('a second launch brings the open window forward instead of making another', () => {
    windows.list = [{ id: 7, type: 'main', isDestroyed: () => false }]
    const { app, handlers } = fakeApp(true)
    registerSecondInstance(app, openMainWindow)
    handlers.get('second-instance')!()
    expect(windows.created).toStrictEqual([])
  })

  it('a second launch before the first copy is ready opens the window once it is', async () => {
    const opened = vi.fn()
    const { app, handlers, ready } = fakeApp(false)
    registerSecondInstance(app, opened)
    handlers.get('second-instance')!()
    expect(opened).not.toHaveBeenCalled()
    ready()
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith('second-instance'))
  })

  it('a start for joining screens that finds this copy running opens no window (REQ-002 AC1)', async () => {
    const { startedWindowless, SERVE_WINDOWLESS_ARG } = await import('../serve/startServer')
    const { app, handlers } = fakeApp(true)
    registerSecondInstance(app, openMainWindow, startedWindowless)
    handlers.get('second-instance')!({}, ['/apps/Example', SERVE_WINDOWLESS_ARG])
    expect(windows.created).toStrictEqual([])
    // An ordinary second launch still opens it.
    handlers.get('second-instance')!({}, ['/apps/Example'])
    expect(windows.created).toHaveLength(1)
  })

  it('a dock window alone does not count as the main window: a main window is made', () => {
    windows.list = [{ id: 3, type: 'dock', isDestroyed: () => false }]
    openMainWindow('activate')
    expect(windows.created).toHaveLength(1)
  })

  it('the lock is taken after the profile folder is final and before anything reads or writes it', () => {
    // index.ts is the bootstrap: read its order rather than importing it.
    const source = readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8')
    const lock = source.indexOf('singleInstance.hold(app)')
    expect(lock).toBeGreaterThan(0)
    // Every userData override comes first: dev, first start, simulated update, e2e.
    const lastOverride = source.lastIndexOf("app.setPath('userData'", lock)
    expect(lastOverride).toBeGreaterThan(0)
    expect(source.indexOf("app.setPath('userData'", lock)).toBe(-1)
    // The profile is read or written only after it.
    for (const later of ['buildApplicationMenu()', 'loadSettingsSyncFromDisk()', 'actorStore.initializeProcess()', 'getInterruptStore().load()', 'registerLifecycleHandlers()', 'app.whenReady()']) {
      expect(source.indexOf(later), later).toBeGreaterThan(lock)
    }
  })
})
