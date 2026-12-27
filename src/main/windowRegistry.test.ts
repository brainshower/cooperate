// Test Plan: context-service §4.1.9
import { describe, it, expect, afterEach, vi } from 'vitest'

// windowRegistry only touches win.id / win.on / win.isDestroyed for the bits
// under test, so a lightweight fake stands in for a real BrowserWindow.
vi.mock('electron', () => {
  const electron = { BrowserWindow: {} }
  return { ...electron, default: electron }
})
vi.mock('./perf/perfMonitor', () => ({ PERF_ENABLED: false, countIpc: () => {} }))

const {
  registerWindow,
  getActiveMainWindow,
  getLastFocusedWindow,
  getWindowWorkspaceId,
  setDockWindowState,
  listDockWindows,
  closeWindowsForWorkspace,
  setWindowOwner,
  windowForPopup,
  windowForRenderer,
  sendToWindow,
  claimMainWorkspace,
  mainWorkspaceOwner,
  takeInitialSession,
} = await import('./windowRegistry')

interface FakeWin {
  id: number
  destroyed: boolean
  bounds: { x: number; y: number; width: number; height: number }
  on(ev: string, cb: () => void): void
  emit(ev: string): void
  isDestroyed(): boolean
  getBounds(): { x: number; y: number; width: number; height: number }
  destroy(): void
  webContents: { send: () => void }
}

let nextId = 1
const created: FakeWin[] = []

function makeWin(): FakeWin {
  const listeners: Record<string, Array<() => void>> = {}
  const win: FakeWin = {
    id: nextId++,
    destroyed: false,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    on(ev, cb) { (listeners[ev] ??= []).push(cb) },
    emit(ev) { (listeners[ev] ?? []).forEach((f) => f()) },
    isDestroyed() { return this.destroyed },
    getBounds() { return this.bounds },
    destroy() { this.destroyed = true; this.emit('closed') },
    webContents: { send: () => {} },
  }
  created.push(win)
  return win
}

function register(type: 'main' | 'dock' | 'navigator', workspaceId?: string): FakeWin {
  const win = makeWin()
  registerWindow(win as never, type, workspaceId)
  return win
}

function destroy(win: FakeWin): void {
  win.destroyed = true
  win.emit('closed')
}

afterEach(() => {
  // Tear down every window so module-level maps don't leak across tests.
  for (const win of created) if (!win.destroyed) destroy(win)
  created.length = 0
})

describe('main window workspace ownership', () => {
  // Requirement: REQ-015 Explicit sibling views shall survive the original view.
  it('T-I-23.4.301 one workspace per main window with explicit sibling views', () => {
    const a = register('main')
    const b = register('main')
    expect(claimMainWorkspace('alpha', a.id)).toBe(true)
    expect(claimMainWorkspace('beta', a.id)).toBe(false)
    expect(claimMainWorkspace('alpha', b.id, true)).toBe(true)
    destroy(a)
    expect(mainWorkspaceOwner('alpha')).toBe(b.id)
  })

  it('reserves a workspace for the first claimant until its main window closes', () => {
    const first = register('main')
    const second = register('main')
    const dock = register('dock', 'shared')
    expect(claimMainWorkspace('shared', dock.id)).toBe(false)
    expect(claimMainWorkspace('shared', first.id)).toBe(true)
    expect(claimMainWorkspace('shared', second.id)).toBe(false)
    expect(mainWorkspaceOwner('shared')).toBe(first.id)

    destroy(first)
    expect(mainWorkspaceOwner('shared')).toBeUndefined()
    expect(claimMainWorkspace('shared', second.id)).toBe(true)
  })

  it('allows one full restore on launch and another after all main windows close', () => {
    const first = register('main')
    const second = register('main')
    expect(takeInitialSession(second.id)).toBe(false)
    expect(takeInitialSession(first.id)).toBe(true)
    expect(takeInitialSession(first.id)).toBe(false)
    destroy(first)
    destroy(second)
    expect(takeInitialSession(register('main').id)).toBe(true)
  })
})

describe('getActiveMainWindow', () => {
  it('returns the most recently registered main window by default', () => {
    register('main')
    const b = register('main')
    expect(getActiveMainWindow()).toBe(b)
  })

  it('tracks focus — the last-focused main window wins', () => {
    const a = register('main')
    register('main')
    a.emit('focus')
    expect(getActiveMainWindow()).toBe(a)
  })

  it('ignores focus from non-main windows', () => {
    const main = register('main')
    const dock = register('dock', 'w1')
    dock.emit('focus')
    expect(getActiveMainWindow()).toBe(main)
  })

  it('falls back to another live main window when the active one closes', () => {
    const a = register('main')
    const b = register('main')
    a.emit('focus')
    destroy(a)
    expect(getActiveMainWindow()).toBe(b)
  })

  it('returns undefined when no main window exists', () => {
    register('dock', 'w1')
    expect(getActiveMainWindow()).toBeUndefined()
  })
})

describe('getWindowWorkspaceId', () => {
  it('returns the workspace a dock/panel window was created for', () => {
    const dock = register('dock', 'workspace-abc')
    expect(getWindowWorkspaceId(dock.id)).toBe('workspace-abc')
  })

  it('dock-state sync can NOT change the window workspace id (creation is the single source of truth)', () => {
    const dock = register('dock', 'ws-created')
    // A stale renderer might still echo a workspaceId (e.g. its process-local
    // stub) — it must be ignored, or the window would drop out of session.json.
    setDockWindowState(dock.id, {
      dockState: { zones: {} } as never,
      panels: {},
      workspaceId: 'synced-ws',
    } as never)
    expect(getWindowWorkspaceId(dock.id)).toBe('ws-created')
  })

  it('returns undefined for an unknown window', () => {
    expect(getWindowWorkspaceId(99999)).toBeUndefined()
  })
})

describe('closeWindowsForWorkspace', () => {
  it('destroys dock windows of the given workspace and leaves others', () => {
    const main = register('main')
    const dockA = register('dock', 'ws-A')
    const dockA2 = register('dock', 'ws-A')
    const dockB = register('dock', 'ws-B')

    closeWindowsForWorkspace('ws-A')

    expect(dockA.destroyed).toBe(true)
    expect(dockA2.destroyed).toBe(true)
    expect(dockB.destroyed).toBe(false)
    expect(main.destroyed).toBe(false)
  })

  it('is a no-op for a workspace with no detached windows', () => {
    const dock = register('dock', 'ws-A')
    closeWindowsForWorkspace('ws-other')
    expect(dock.destroyed).toBe(false)
  })
})

describe('listDockWindows', () => {
  // FIX: DockWindowShell used to sync {...getSnapshot()} (i.e. {zones, locations})
  // with NO `dockState` field, so listDockWindows() produced snapshots whose
  // dockState was undefined and restore threw "Cannot read properties of
  // undefined (reading 'zones')". This locks in the contract that the shell now
  // feeds a populated `dockState`.
  function tabsDockState() {
    return {
      zones: {
        left: { position: 'left', visible: false, size: 0, layout: null },
        right: { position: 'right', visible: false, size: 0, layout: null },
        bottom: { position: 'bottom', visible: false, size: 0, layout: null },
        center: {
          position: 'center',
          visible: true,
          size: 0,
          layout: { type: 'tabs', id: 'center-stack', panelIds: ['p1'], activeIndex: 0 },
        },
      },
    }
  }

  it('round-trips a populated dockState set via setDockWindowState', () => {
    const dock = register('dock', 'ws-dock')
    dock.bounds = { x: 120, y: 80, width: 900, height: 700 }

    setDockWindowState(dock.id, {
      dockState: tabsDockState() as never,
      panels: { p1: { id: 'p1', type: 'terminal', title: 'zsh', isDirty: false } } as never,
      terminalCwds: { p1: '/work/p1' },
      canvasStates: {},
    })

    const listed = listDockWindows()
    const entry = listed.find((e) => e.windowId === dock.id)
    expect(entry).toBeDefined()
    // The bug: dockState was undefined here. Assert it (and its zones) is present.
    expect(entry!.dockState).toBeDefined()
    expect(entry!.dockState.zones).toBeDefined()
    expect(entry!.dockState.zones.center.layout).toStrictEqual({
      type: 'tabs',
      id: 'center-stack',
      panelIds: ['p1'],
      activeIndex: 0,
    })
    expect(entry!.workspaceId).toBe('ws-dock')
    expect(entry!.bounds).toStrictEqual({ x: 120, y: 80, width: 900, height: 700 })
    expect(entry!.terminalCwds).toStrictEqual({ p1: '/work/p1' })
  })

  it('omits dock windows that have not synced any state yet', () => {
    const dock = register('dock', 'ws-unsynced')
    expect(listDockWindows().find((e) => e.windowId === dock.id)).toBeUndefined()
  })
})

describe('getLastFocusedWindow (Context Service REQ-009 AC2)', () => {
  it('T-U-020 tracks main and dock windows alike, falls back sensibly on close, and leaves the main-only record unchanged', () => {
    const main = register('main')
    const dock = register('dock', 'ws-1')
    // Focus a dock window: it becomes the last-focused window of either type,
    // while the main-only record still points at the main window.
    dock.emit('focus')
    expect(getLastFocusedWindow()).toBe(dock)
    expect(getActiveMainWindow()).toBe(main)
    // Focus the main window again.
    main.emit('focus')
    expect(getLastFocusedWindow()).toBe(main)
    // Focus the dock window, then close it: the record falls back to the
    // active main window rather than a destroyed one.
    dock.emit('focus')
    destroy(dock)
    expect(getLastFocusedWindow()).toBe(main)
    // Closing the main window too leaves nothing to fall back to.
    destroy(main)
    expect(getLastFocusedWindow()).toBeUndefined()
    // A freshly registered window seeds the record before any focus event.
    const second = register('main')
    expect(getLastFocusedWindow()).toBe(second)
  })
})

describe('the Navigator acts for the main window that draws it', () => {
  const focusable = (win: FakeWin, focused: boolean) => Object.assign(win, { isFocused: () => focused })

  it('an explicitly requested Navigator receives the menu even when unfocused', () => {
    const main = focusable(register('main'), false)
    const nav = focusable(register('navigator'), false)
    setWindowOwner(nav.id, main.id)
    expect(windowForPopup(main as never, true)).toBe(nav)
  })

  it('normal menus stay on their window and cannot use another window\'s Navigator', () => {
    const main = focusable(register('main'), true)
    const nav = focusable(register('navigator'), false)
    setWindowOwner(nav.id, main.id)
    expect(windowForPopup(main as never)).toBe(main)
    const other = focusable(register('main'), false)
    expect(windowForPopup(other as never, true)).toBe(other)
  })

  it('a closed Navigator is never used', () => {
    const main = focusable(register('main'), false)
    const nav = focusable(register('navigator'), true)
    setWindowOwner(nav.id, main.id)
    destroy(nav)
    expect(windowForPopup(main as never, true)).toBe(main)
  })

  it('messages sent to the Navigator reach its main window', () => {
    const main = register('main')
    const nav = register('navigator')
    setWindowOwner(nav.id, main.id)
    const mainSend = vi.fn(); const navSend = vi.fn()
    main.webContents.send = mainSend; nav.webContents.send = navSend
    sendToWindow(nav.id, 'menu:trigger', 'commandPalette')
    expect(mainSend).toHaveBeenCalledWith('menu:trigger', 'commandPalette')
    expect(navSend).not.toHaveBeenCalled()
  })
})


describe('windowForRenderer', () => {
  it('resolves the actual owner even when another main window is active', () => {
    const owner = register('main')
    const other = register('main')
    const nav = register('navigator')
    setWindowOwner(nav.id, owner.id)
    other.emit('focus')
    expect(windowForRenderer(nav as never)).toBe(owner)
  })

  it('returns main and dock windows themselves', () => {
    for (const type of ['main', 'dock'] as const) {
      const win = register(type)
      expect(windowForRenderer(win as never)).toBe(win)
    }
  })

  it('does not fall back when the owner is destroyed', () => {
    const owner = register('main')
    const nav = register('navigator')
    setWindowOwner(nav.id, owner.id)
    destroy(owner)
    expect(windowForRenderer(nav as never)).toBeUndefined()
    destroy(nav)
    expect(windowForRenderer(nav as never)).toBeUndefined()
  })
})
