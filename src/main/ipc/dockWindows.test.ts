// Dock-window handlers — saving and restoring dock windows, detaching a panel, and routing reveal, close and reload to a panel's window
// Test Plan: phase-4-ask-channel §4.1
// NO-TRACE: no Test Plan case for the dock-window channels other than the ask reveal (AUX-4.1.43,
// AUX-4.1.44).
//
// The handlers run against the real window registry and window panel list (fake BrowserWindows
// registered with registerWindow, panels reported with setWindowPanels) and the real interrupt
// store (in a temp folder standing for the app's data folder). They pin:
//   • DOCK_WINDOW_SYNC_STATE updates the persistence cache that DOCK_WINDOWS_LIST reads, keyed by
//     the SENDER window, and can never change the window's creation-time workspaceId.
//   • A sync from an unknown or unregistered sender is ignored.
//   • DOCK_WINDOW_RESTORE makes a window through the injected createWindow, applies the snapshot's
//     bounds, defers DOCK_WINDOW_INIT and a reveal without focus to did-finish-load, and returns
//     the new window id, or null for a snapshot with no restorable first tab.
//   • Detached and restored windows can be saved before their renderers load.
//   • FOCUS_WINDOW_PANEL, CLOSE_WINDOW_PANEL and RELOAD_WINDOW_PANEL route through the window
//     panel list to the panel's owner window.
//
// Faked: Electron (windows, screen, IPC). The drag handlers' own collaborators are replaced with
// empty modules: the terminal registry (`./terminal`, it loads node-pty), the drag ghost window
// and the attached-chat transfer (both create Electron windows or reach the agent runtime); no
// test here detaches a terminal or a chat.
import fs from 'node:fs'
import { describe, it, expect, afterEach, afterAll, beforeAll, vi } from 'vitest'
import { makeTestTemp } from '../../test/testTempFolder'

const hoisted = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  senderToWin: new Map<unknown, unknown>(),
  userData: '',
}))

vi.mock(import('electron'), () => ({
  app: { getPath: () => hoisted.userData },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      hoisted.handlers.set(channel, fn)
    },
    on: () => {},
  },
  BrowserWindow: {
    fromWebContents: (sender: unknown) => hoisted.senderToWin.get(sender),
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 200, y: 200 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }),
  },
}) as unknown as typeof import('electron'))
vi.mock(import('../windows/dragGhost'), () => ({}) as typeof import('../windows/dragGhost'))
vi.mock(import('./terminal'), () => ({}) as typeof import('./terminal'))
vi.mock(import('../../agent/main/attachedChats'), () => ({}) as typeof import('../../agent/main/attachedChats'))

const { registerWindow } = await import('../windowRegistry')
const { setWindowPanels } = await import('../windowPanels')
const { getInterruptStore } = await import('../interrupts/ipcInterrupts')
const { registerDockWindowHandlers } = await import('./dockWindows')
const { registerDragHandlers } = await import('./dragHandlers')
const {
  DOCK_WINDOW_INIT,
  DOCK_WINDOW_SYNC_STATE,
  DOCK_WINDOWS_LIST,
  DOCK_WINDOW_RESTORE,
  DRAG_DETACH,
  FOCUS_WINDOW_PANEL,
  CLOSE_WINDOW_PANEL,
  REVEAL_PANEL_IN_WINDOW,
  CLOSE_PANEL_IN_WINDOW,
  RELOAD_WINDOW_PANEL,
  RELOAD_PANEL_IN_WINDOW,
  NOTIFY_ACTION,
} = await import('../../shared/ipc-channels')
type DetachedDockWindowSnapshot = import('../../shared/types').DetachedDockWindowSnapshot
type DockWindowInitPayload = import('../../shared/types').DockWindowInitPayload
type DockWindowSyncState = import('../../shared/types').DockWindowSyncState
type PanelState = import('../../shared/types').PanelState
type PanelTransferSnapshot = import('../../shared/types').PanelTransferSnapshot
type WindowDockState = import('../../shared/types').WindowDockState
type CreateWindow = Parameters<typeof registerDockWindowHandlers>[0]['createWindow']

// -----------------------------------------------------------------------------
// Fake BrowserWindow, as in windowPanels.test.ts, with what the restore path touches
// (setBounds, show, webContents.once).
// -----------------------------------------------------------------------------

interface FakeWin {
  id: number
  sent: Array<{ channel: string, args: unknown[] }>
  focused: number
  shown: number
  bounds: unknown[]
  fireClosed: () => void
  fireDidFinishLoad: () => void
  win: never
}

const liveWindows = new Set<FakeWin>()

function makeWin(id: number): FakeWin {
  const handlers: Record<string, () => void> = {}
  const wcOn: Record<string, Array<() => void>> = {}
  const wcOnce: Record<string, Array<() => void>> = {}
  const fake: FakeWin = {
    id,
    sent: [],
    focused: 0,
    shown: 0,
    bounds: [],
    // Closing a window destroys its page too: the window-loading record (`windowLoading.opening`
    // joins a restored window's page) forgets it, so a later test's window isn't told another is loading.
    fireClosed: () => {
      handlers.closed?.()
      for (const listener of wcOn.destroyed ?? []) listener()
    },
    fireDidFinishLoad: () => {
      const fired = wcOnce['did-finish-load'] ?? []
      wcOnce['did-finish-load'] = []
      fired.forEach((f) => f())
    },
    win: {
      id,
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: () => {},
      focus: () => { fake.focused++ },
      show: () => { fake.shown++ },
      setBounds: (b: unknown) => { fake.bounds.push(b) },
      isAlwaysOnTop: () => false,
      setAlwaysOnTop: () => {},
      getBounds: () => ({ x: 5, y: 6, width: 800, height: 600 }),
      on: (event: string, cb: () => void) => { handlers[event] = cb },
      once: () => {},
      webContents: {
        id,
        on: (event: string, cb: () => void) => { (wcOn[event] ??= []).push(cb) },
        isDestroyed: () => false,
        send: (channel: string, ...args: unknown[]) => fake.sent.push({ channel, args }),
        once: (event: string, cb: () => void) => { (wcOnce[event] ??= []).push(cb) },
      },
    } as never,
  }
  liveWindows.add(fake)
  return fake
}

/** Register a window of `type` for `workspaceId` and track it for teardown. */
function open(id: number, type: 'main' | 'dock', workspaceId?: string): FakeWin {
  const fake = makeWin(id)
  registerWindow(fake.win, type, workspaceId)
  return fake
}

// The handlers are registered once with a swappable createWindow (the app injects
// windowFactory.createWindow here).
const createWindow = vi.fn<CreateWindow>()

beforeAll(() => {
  hoisted.userData = fs.realpathSync(makeTestTemp('dock-windows-'))
  registerDockWindowHandlers({ createWindow })
  registerDragHandlers({ createWindow })
})

afterEach(() => {
  // Close every window created in the test so the shared registry resets.
  for (const w of [...liveWindows]) w.fireClosed()
  liveWindows.clear()
  hoisted.senderToWin.clear()
  createWindow.mockReset()
})

afterAll(() => {
  getInterruptStore().dispose()
  fs.rmSync(hoisted.userData, { recursive: true, force: true })
})

const invoke = (channel: string, sender: unknown, ...args: unknown[]): unknown =>
  hoisted.handlers.get(channel)!({ sender }, ...args)

/** Register a sender object resolving to `win` (or to nothing when win is null). */
function senderFor(win: FakeWin | null): object {
  const sender = {}
  if (win) hoisted.senderToWin.set(sender, win.win)
  return sender
}

const routed = (win: FakeWin, ...channels: string[]) => win.sent.filter(message => channels.includes(message.channel))

const emptyZone = (position: 'left' | 'right' | 'bottom' | 'center') =>
  ({ position, visible: false, size: 0, layout: null })

/** Zones with a single center tab stack hosting the given panelIds. */
function zonesWith(panelIds: string[]): WindowDockState {
  return {
    left: emptyZone('left'),
    right: emptyZone('right'),
    bottom: emptyZone('bottom'),
    center: {
      position: 'center',
      visible: true,
      size: 0,
      layout: { type: 'tabs', id: 'stack-1', panelIds, activeIndex: 0 },
    },
  }
}

const panel = (id: string): PanelState =>
  ({ id, type: 'terminal', title: `Terminal ${id}`, isDirty: false }) as PanelState

function syncState(panelIds: string[]): DockWindowSyncState {
  return {
    dockState: { zones: zonesWith(panelIds) },
    panels: Object.fromEntries(panelIds.map((id) => [id, panel(id)])),
    canvasStates: {},
  }
}

function restoreSnapshot(
  panelIds: string[],
  panels: Record<string, PanelState>,
): DetachedDockWindowSnapshot & { initPayload: DockWindowInitPayload } {
  return {
    dockState: { zones: zonesWith(panelIds) },
    panels,
    bounds: { x: 10, y: 20, width: 640, height: 480 },
    workspaceId: 'ws-A',
    canvasStates: {},
    initPayload: {
      panels,
      dockState: zonesWith(panelIds),
      workspaceId: 'ws-A',
      restore: true,
      canvasStates: {},
    },
  }
}

describe('DOCK_WINDOW_SYNC_STATE / DOCK_WINDOWS_LIST', () => {
  it('caches the sender window\'s state for the list, keyed by the sender', async () => {
    const dock = open(201, 'dock', 'ws-A')
    open(1, 'main', 'ws-A')

    // A dock window that never synced has no persistable state yet.
    await expect(invoke(DOCK_WINDOWS_LIST, senderFor(null))).resolves.toStrictEqual([])

    await invoke(DOCK_WINDOW_SYNC_STATE, senderFor(dock), syncState(['t1']))

    const list = (await invoke(DOCK_WINDOWS_LIST, senderFor(null))) as Array<Record<string, unknown>>
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      windowId: 201,
      workspaceId: 'ws-A',
      bounds: { x: 5, y: 6, width: 800, height: 600 }, // live window bounds, not synced
    })
    expect(Object.keys((list[0] as { panels: object }).panels)).toStrictEqual(['t1'])
  })

  it('replaces the cached state with a later sync from the same window', async () => {
    const dock = open(201, 'dock', 'ws-A')
    await invoke(DOCK_WINDOW_SYNC_STATE, senderFor(dock), syncState(['t1']))

    await invoke(DOCK_WINDOW_SYNC_STATE, senderFor(dock), syncState(['t1', 't2']))

    const relisted = (await invoke(DOCK_WINDOWS_LIST, senderFor(null))) as Array<{ panels: object }>
    expect(Object.keys(relisted[0].panels)).toStrictEqual(['t1', 't2'])
  })

  it('cannot change the window\'s creation-time workspaceId via a sync payload', async () => {
    const dock = open(202, 'dock', 'ws-A')

    // DockWindowSyncState carries no workspaceId; a hostile or stale extra field must not leak
    // through either (main's creation-time value wins).
    const poisoned = { ...syncState(['t1']), workspaceId: 'ws-EVIL' }
    await invoke(DOCK_WINDOW_SYNC_STATE, senderFor(dock), poisoned)

    const list = (await invoke(DOCK_WINDOWS_LIST, senderFor(null))) as Array<{ workspaceId: string }>
    expect(list[0].workspaceId).toBe('ws-A')
  })

  it('ignores a sync whose sender resolves to no window', async () => {
    open(203, 'dock', 'ws-A')
    // fromWebContents finds nothing for this sender (e.g. window already gone).
    await expect(
      invoke(DOCK_WINDOW_SYNC_STATE, senderFor(null), syncState(['t1'])),
    ).resolves.toBeUndefined()
    await expect(invoke(DOCK_WINDOWS_LIST, senderFor(null))).resolves.toStrictEqual([])
  })

  it('never lists a sync from a window the registry does not track', async () => {
    // Electron knows the sender's window, but it was never registerWindow()ed. The state is
    // cached by window id, but the list is registry-driven, so the entry is not listed.
    const rogue = makeWin(999)
    await invoke(DOCK_WINDOW_SYNC_STATE, senderFor(rogue), syncState(['t1']))
    await expect(invoke(DOCK_WINDOWS_LIST, senderFor(null))).resolves.toStrictEqual([])
  })
})

describe('DRAG_DETACH', () => {
  it('lists the detached panel for session saves before the new renderer loads', async () => {
    const rootPanel = panel('t1')
    const snapshot: PanelTransferSnapshot = {
      panel: rootPanel,
      geometry: { origin: { x: 0, y: 0 }, size: { width: 800, height: 600 } },
      sourceLocation: { type: 'dock', zone: 'center', stackId: 'stack-1' },
    }
    createWindow.mockImplementationOnce(params => open(290, 'dock', params?.workspaceId).win)

    await expect(invoke(DRAG_DETACH, senderFor(null), snapshot, 'ws-A')).resolves.toBe(290)

    await expect(invoke(DOCK_WINDOWS_LIST, senderFor(null))).resolves.toMatchObject([{
      windowId: 290,
      workspaceId: 'ws-A',
      panels: { t1: rootPanel },
      dockState: { zones: { center: { layout: { panelIds: ['t1'] } } } },
    }])
  })
})

describe('DOCK_WINDOW_RESTORE', () => {
  it('makes a dock window, applies bounds, and defers init and reveal to did-finish-load', async () => {
    const restored = makeWin(300)
    createWindow.mockImplementation((params) => {
      // As windowFactory.createWindow does: the new window is in the registry (sendToWindow
      // drops messages to a window it does not know).
      registerWindow(restored.win, params?.type as 'dock', params?.workspaceId)
      return restored.win
    })
    const payload = restoreSnapshot(['t1'], { t1: panel('t1') })

    const result = await invoke(DOCK_WINDOW_RESTORE, senderFor(null), payload)

    expect(result).toBe(300)
    expect(createWindow).toHaveBeenCalledExactlyOnceWith({ type: 'dock', workspaceId: 'ws-A' })
    expect(restored.bounds).toStrictEqual([payload.bounds])
    await expect(invoke(DOCK_WINDOWS_LIST, senderFor(null))).resolves.toMatchObject([{
      windowId: 300,
      workspaceId: 'ws-A',
      dockState: payload.dockState,
      panels: payload.panels,
    }])
    // Nothing is sent or shown until the renderer finishes loading.
    expect(restored.sent).toStrictEqual([])
    expect(restored.shown).toBe(0)
  })

  it('sends the restored window its state once it loads, and shows it without taking focus', async () => {
    const restored = makeWin(301)
    createWindow.mockImplementation((params) => {
      registerWindow(restored.win, params?.type as 'dock', params?.workspaceId)
      return restored.win
    })
    const payload = restoreSnapshot(['t1'], { t1: panel('t1') })
    await invoke(DOCK_WINDOW_RESTORE, senderFor(null), payload)

    restored.fireDidFinishLoad()

    expect(routed(restored, DOCK_WINDOW_INIT)).toStrictEqual([{ channel: DOCK_WINDOW_INIT, args: [payload.initPayload] }])
    // Revealed without stealing focus from the main window mid-startup.
    expect(restored.shown).toBe(1)
    expect(restored.focused).toBe(0)
  })

  it('returns null when the dock state has no top-level panels', async () => {
    const payload = restoreSnapshot([], {})
    payload.dockState.zones.center.layout = null
    payload.initPayload.dockState.center.layout = null

    await expect(invoke(DOCK_WINDOW_RESTORE, senderFor(null), payload)).resolves.toBeNull()
    expect(createWindow).not.toHaveBeenCalled()
  })

  it('returns null when the FIRST top-level panel record is missing, even if later tabs are restorable', async () => {
    // Current behavior: only the first zone panel id is checked, so a ghost first tab (a stale
    // layout after an incomplete flush) drops the whole window, the restorable 't1' too. See
    // the matching renderer-side `.fails` pin in session.restoreDockWindow.test.ts (finding A5-4-05).
    const payload = restoreSnapshot(['ghost', 't1'], { t1: panel('t1') })

    await expect(invoke(DOCK_WINDOW_RESTORE, senderFor(null), payload)).resolves.toBeNull()
    expect(createWindow).not.toHaveBeenCalled()
  })
})

describe('FOCUS_WINDOW_PANEL', () => {
  it('reveals a panel by focusing its owner window and asking it to surface', async () => {
    const main = open(1, 'main', 'ws-A')
    const dock = open(210, 'dock', 'ws-A')
    setWindowPanels(210, [{ panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' }])

    await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(null), 't1')).resolves.toBe(true)

    expect(main.focused).toBe(0)
    expect(dock.focused).toBeGreaterThan(0)
    expect(routed(dock, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([{ channel: REVEAL_PANEL_IN_WINDOW, args: ['t1'] }])
  })

  it('forwards an optional durable chat selection to the owning renderer', async () => {
    const source = open(1, 'main', 'ws-A')
    const dock = open(214, 'dock', 'ws-A')
    setWindowPanels(214, [{ panelId: 'agent-panel', type: 'cateAgent', title: 'Investigator', workspaceId: 'ws-A' }])

    await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(source), 'agent-panel', undefined, 'archived-chat')).resolves.toBe(true)

    expect(routed(dock, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([{ channel: REVEAL_PANEL_IN_WINDOW, args: ['agent-panel', 'archived-chat'] }])
    expect(routed(source, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([])
  })

  it('rejects malformed chat selections before focusing or revealing a window', async () => {
    const dock = open(215, 'dock', 'ws-A')
    setWindowPanels(215, [{ panelId: 'agent-panel', type: 'cateAgent', title: 'Investigator', workspaceId: 'ws-A' }])

    await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(null), 'agent-panel', undefined, 42)).rejects.toThrow('Invalid chat reveal')
    expect(routed(dock, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([])
    expect(dock.focused).toBe(0)
  })

  it('routes card reveal requests to the board owner window', async () => {
    const dock = open(214, 'dock', 'ws-A')
    setWindowPanels(214, [{ panelId: 'board1', type: 'kanban', title: 'Research', workspaceId: 'ws-A', boardId: 'b1' }])

    await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(null), 'board1', undefined, undefined, { cardId: 'c1' })).resolves.toBe(true)

    expect(routed(dock, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([{ channel: REVEAL_PANEL_IN_WINDOW, args: ['board1', undefined, { cardId: 'c1' }] }])
  })

  it('rejects a malformed reveal target before revealing anything', async () => {
    const dock = open(214, 'dock', 'ws-A')
    setWindowPanels(214, [{ panelId: 'board1', type: 'kanban', title: 'Research', workspaceId: 'ws-A', boardId: 'b1' }])

    await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(null), 'board1', undefined, undefined, { line: -2 })).rejects.toThrow('Invalid panel reveal target')
    expect(routed(dock, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([])
  })

  it('returns false without side effects for an unknown panel', async () => {
    const dock = open(212, 'dock', 'ws-A')
    setWindowPanels(212, [{ panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' }])

    await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(null), 'nope')).resolves.toBe(false)

    expect(dock.focused).toBe(0)
    expect(routed(dock, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([])
  })
})

describe('FOCUS_WINDOW_PANEL with an interrupt to reveal', () => {
  const ask = (extra: { askerPanelId?: string, workspaceId?: string } = {}) => getInterruptStore().create({
    actor: { id: 'agent:one', displayName: 'Researcher', kind: 'agent', color: '#123456' },
    workspaceId: 'ws-A', source: 'ask_user', askerPanelId: 't1', payload: { questions: [{ text: 'Which one?' }] }, ...extra,
  })

  // Requirement: REQ-012: When a pending ask's panel is in a detached window, the reveal shall reach that panel in its window.
  it('AUX-4.1.43 routes a validated revealInterrupt action only to the panel owner', async () => {
    const source = open(1, 'main', 'ws-A')
    const dock = open(210, 'dock', 'ws-A')
    setWindowPanels(210, [{ panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' }])
    const record = ask()

    await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(source), 't1', record.id)).resolves.toBe(true)

    expect(routed(dock, REVEAL_PANEL_IN_WINDOW, NOTIFY_ACTION)).toStrictEqual([
      { channel: REVEAL_PANEL_IN_WINDOW, args: ['t1'] },
      { channel: NOTIFY_ACTION, args: [{ type: 'revealInterrupt', interruptId: record.id }] },
    ])
    expect(routed(source, NOTIFY_ACTION)).toStrictEqual([])
  })

  // Requirement: REQ-012: If a reveal names an ask that is unknown, already answered, of another workspace or of another panel, or an id that is not text, then the app shall reveal no panel, so a row reveals only its own ask's panel.
  describe('AUX-4.1.44 rejects stale, mismatched, and malformed interrupt routes', () => {
    it.each([
      { case: 'an unknown ask', id: () => 'ask-unknown' as unknown },
      { case: 'an answered ask', id: () => { const record = ask(); getInterruptStore().resolve(record.id, 'accept'); return record.id } },
      { case: 'an ask of another workspace', id: () => ask({ workspaceId: 'ws-B' }).id },
      { case: 'an ask of another panel', id: () => ask({ askerPanelId: 'other' }).id },
      { case: 'an id that is not text', id: () => 42 },
    ])('refuses $case', async ({ id }) => {
      const dock = open(213, 'dock', 'ws-A')
      setWindowPanels(213, [{ panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' }])

      await expect(invoke(FOCUS_WINDOW_PANEL, senderFor(null), 't1', id())).rejects.toThrow('Invalid interrupt reveal')
      expect(routed(dock, NOTIFY_ACTION, REVEAL_PANEL_IN_WINDOW)).toStrictEqual([])
    })
  })
})

describe('CLOSE_WINDOW_PANEL / RELOAD_WINDOW_PANEL', () => {
  it('routes a close request to the owner window (which runs its own gates)', async () => {
    const main = open(1, 'main', 'ws-A')
    const dock = open(211, 'dock', 'ws-A')
    setWindowPanels(211, [{ panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' }])

    await invoke(CLOSE_WINDOW_PANEL, senderFor(null), 't1')

    expect(main.focused).toBe(0)
    expect(dock.focused).toBeGreaterThan(0)
    expect(routed(dock, CLOSE_PANEL_IN_WINDOW)).toStrictEqual([{ channel: CLOSE_PANEL_IN_WINDOW, args: ['t1'] }])
  })

  it('routes a reload request to the owner window', async () => {
    open(1, 'main', 'ws-A')
    const dock = open(211, 'dock', 'ws-A')
    setWindowPanels(211, [{ panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' }])

    await invoke(RELOAD_WINDOW_PANEL, senderFor(null), 't1')

    expect(routed(dock, RELOAD_PANEL_IN_WINDOW)).toStrictEqual([{ channel: RELOAD_PANEL_IN_WINDOW, args: ['t1'] }])
  })

  it('closes nothing for an unknown panel', async () => {
    const dock = open(212, 'dock', 'ws-A')
    setWindowPanels(212, [{ panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' }])

    await expect(invoke(CLOSE_WINDOW_PANEL, senderFor(null), 'nope')).resolves.toBeUndefined()

    expect(dock.focused).toBe(0)
    expect(routed(dock, CLOSE_PANEL_IN_WINDOW)).toStrictEqual([])
  })
})
