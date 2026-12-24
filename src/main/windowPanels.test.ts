// =============================================================================
// Cross-window panel discovery — main-process integration.
//
// Every window reports its panels via WINDOW_PANELS_REPORT; main keeps the latest
// report per window, flattens them into one shadow list, broadcasts it (only on
// change) to every window, drops a window's panels on close, and reveals a panel
// by focusing its owning window. Also pins the Phase-D split: the dock/panel
// SESSION-persistence syncs no longer drive discovery.
// =============================================================================
// Test Plan: phase-2-actors-and-ownership §4.2

import { describe, it, expect, afterEach, vi, test } from 'vitest'

// windowRegistry only uses BrowserWindow.fromWebContents (not exercised here);
// a stub class satisfies the import.
vi.mock('electron', () => ({ BrowserWindow: class {} }))
vi.mock('./perf/perfMonitor', () => ({ PERF_ENABLED: false, countIpc: vi.fn() }))

import {
  registerWindow,
  setDockWindowState,
} from './windowRegistry'
import {
  setWindowPanels,
  upsertWindowPanel,
  removeWindowPanel,
  getWindowPanels,
  revealWindowPanel,
  closeWindowPanel, reloadWindowPanel,
  subscribeWindowPanelRemoved,
  subscribeWindowReport,
  beginWindowPanelTransfer,
  abortWindowPanelTransfer,
} from './windowPanels'
import { WINDOW_PANELS_CHANGED, REVEAL_PANEL_IN_WINDOW, CLOSE_PANEL_IN_WINDOW, RELOAD_PANEL_IN_WINDOW } from '../shared/ipc-channels'
import type { WindowPanelInfo, WindowPanelReport, PanelState } from '../shared/types'

// -----------------------------------------------------------------------------
// A fake BrowserWindow that records IPC sends and exposes its lifecycle handlers
// so a test can simulate focus/close. Each test tears its windows down so the
// module-level registry (and broadcast signature) start clean.
// -----------------------------------------------------------------------------

interface FakeWin {
  id: number
  sent: Array<{ channel: string; args: unknown[] }>
  focus: ReturnType<typeof vi.fn>
  restore: ReturnType<typeof vi.fn>
  fireClosed: () => void
  /** Simulates a window that died WITHOUT a clean close: isDestroyed() flips
   *  true while the union still holds its last report. */
  destroyed: boolean
  win: never
}

const liveWindows = new Set<FakeWin>()

function makeWin(id: number): FakeWin {
  const handlers: Record<string, () => void> = {}
  const sent: FakeWin['sent'] = []
  const fake: FakeWin = {
    id,
    sent,
    focus: vi.fn(),
    restore: vi.fn(),
    fireClosed: () => handlers['closed']?.(),
    destroyed: false,
    win: {
      id,
      isDestroyed: () => fake.destroyed,
      isMinimized: () => false,
      restore: () => fake.restore(),
      focus: () => fake.focus(),
      // focusWindow toggles always-on-top on non-macOS to force foreground.
      isAlwaysOnTop: () => false,
      setAlwaysOnTop: vi.fn(),
      getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
      on: (event: string, cb: () => void) => { handlers[event] = cb },
      webContents: { send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }) },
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

const report = (panelId: string, type: PanelState['type'], title: string, parentCanvasId?: string): WindowPanelReport =>
  ({ panelId, type, title, workspaceId: 'ws-A', parentCanvasId })

/** All WINDOW_PANELS_CHANGED payloads a window received, in order. */
function broadcastsTo(win: FakeWin): WindowPanelInfo[][] {
  return win.sent
    .filter((m) => m.channel === WINDOW_PANELS_CHANGED)
    .map((m) => m.args[0] as WindowPanelInfo[])
}

afterEach(() => {
  // Close every window created in the test so the registry + signature reset.
  for (const w of [...liveWindows]) w.fireClosed()
  liveWindows.clear()
})

test('retains registered worker identity in reports and broadcasts a rename even with an unchanged title', () => {
  const win = open(149, 'main', 'ws-A')
  const original = { ...report('worker', 'terminal', 'Custom title'), workerIdentity: { actorId: 'ended-worker', displayName: 'fact-finder-4' } }
  upsertWindowPanel(149, original)
  expect(getWindowPanels()[0].workerIdentity).toStrictEqual(original.workerIdentity)
  const before = broadcastsTo(win).length
  setWindowPanels(149, [{ ...original, workerIdentity: { ...original.workerIdentity, displayName: 'Renamed worker' } }])
  expect(broadcastsTo(win)).toHaveLength(before + 1)
  expect(broadcastsTo(win).at(-1)?.[0].workerIdentity?.displayName).toBe('Renamed worker')
})

describe('cross-window panel discovery (main)', () => {
  it('flattens each window\'s reported panels, stamped with owner + type', () => {
    open(101, 'dock', 'ws-A')
    setWindowPanels(101, [
      { panelId: 't1', type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A' },
      { panelId: 'e1', type: 'editor', title: 'file.ts', workspaceId: 'ws-A' },
    ])
    open(102, 'dock', 'ws-B')
    setWindowPanels(102, [{ panelId: 'p1', type: 'browser', title: 'Docs', workspaceId: 'ws-B' }])
    open(1, 'main', 'ws-A')
    setWindowPanels(1, [{ panelId: 'm1', type: 'terminal', title: 'Main Term', workspaceId: 'ws-A' }])

    const byId = Object.fromEntries(getWindowPanels().map((p) => [p.panelId, p]))
    expect(byId.t1).toMatchObject({ type: 'terminal', title: 'Terminal 1', workspaceId: 'ws-A', ownerWindowId: 101, ownerWindowType: 'dock' })
    expect(byId.e1).toMatchObject({ type: 'editor', ownerWindowType: 'dock' })
    expect(byId.p1).toMatchObject({ type: 'browser', title: 'Docs', workspaceId: 'ws-B', ownerWindowId: 102, ownerWindowType: 'dock' })
    expect(byId.m1).toMatchObject({ workspaceId: 'ws-A', ownerWindowId: 1, ownerWindowType: 'main' })
  })

  it('passes through the renderer-resolved parentCanvasId for canvas children', () => {
    open(140, 'dock', 'ws-A')
    setWindowPanels(140, [
      report('cv', 'canvas', 'Canvas'),
      report('leaf1', 'terminal', 'Terminal 1', 'cv'),
      report('leaf2', 'editor', 'a.ts', 'cv'),
      report('top', 'terminal', 'Top Term'),
    ])
    const byId = Object.fromEntries(getWindowPanels().map((p) => [p.panelId, p]))
    expect(byId.leaf1.parentCanvasId).toBe('cv')
    expect(byId.leaf2.parentCanvasId).toBe('cv')
    expect(byId.cv.parentCanvasId).toBeUndefined()
    expect(byId.top.parentCanvasId).toBeUndefined()
  })

  it('passes through list metadata used by the cross-window Cate API', () => {
    open(142, 'dock', 'ws-A')
    setWindowPanels(142, [
      {
        panelId: 'browser-docs',
        type: 'browser',
        title: 'Docs',
        workspaceId: 'ws-A',
        url: 'https://docs.example/',
        focused: true,
      },
      {
        panelId: 'editor-file',
        type: 'editor',
        title: 'a.ts',
        workspaceId: 'ws-A',
        filePath: '/workspace/a.ts',
        focused: false,
      },
    ])

    const byId = Object.fromEntries(getWindowPanels().map((p) => [p.panelId, p]))
    expect(byId['browser-docs']).toMatchObject({ url: 'https://docs.example/', focused: true })
    expect(byId['editor-file']).toMatchObject({ filePath: '/workspace/a.ts', focused: false })
  })

  it('makes one provisional panel routable until the next full renderer report', () => {
    open(143, 'main', 'ws-A')
    setWindowPanels(143, [report('existing', 'terminal', 'Terminal')])

    upsertWindowPanel(143, {
      panelId: 'fresh-browser',
      type: 'browser',
      title: 'https://example.com',
      workspaceId: 'ws-A',
      url: 'https://example.com',
      focused: false,
    })
    expect(getWindowPanels().map((panel) => panel.panelId)).toStrictEqual(['existing', 'fresh-browser'])

    setWindowPanels(143, [report('existing', 'terminal', 'Terminal')])
    expect(getWindowPanels().map((panel) => panel.panelId)).toStrictEqual(['existing'])
  })

  it('evicts a closed panel immediately, before the owner\'s next full report', () => {
    // The close-side mirror of the provisional upsert: without eviction, a
    // close-then-list caller sees the stale union row for a whole report
    // interval and reads the panel as still open.
    const main = open(144, 'main', 'ws-A')
    setWindowPanels(144, [report('keep', 'terminal', 'Terminal'), report('doomed', 'browser', 'Web')])

    const before = broadcastsTo(main).length
    removeWindowPanel('doomed')
    expect(getWindowPanels().map((panel) => panel.panelId)).toStrictEqual(['keep'])
    expect(broadcastsTo(main).length).toBeGreaterThan(before)

    removeWindowPanel('unknown') // absent id: no change, no broadcast
    expect(getWindowPanels().map((panel) => panel.panelId)).toStrictEqual(['keep'])
  })

  it('AUX-2.2.05 moving a panel between windows does not emit panel removal', () => {
    open(145, 'main', 'ws-A')
    open(146, 'dock', 'ws-A')
    const removed = vi.fn()
    const unsubscribe = subscribeWindowPanelRemoved(removed)
    setWindowPanels(145, [report('moving', 'browser', 'Web')])
    expect(beginWindowPanelTransfer('moving')).toBe(true)
    // The real new-window detach removes the source before the destination has
    // finished loading and emitted its first report.
    setWindowPanels(145, [])
    setWindowPanels(146, [report('moving', 'browser', 'Web')])
    expect(removed).not.toHaveBeenCalled()
    expect(getWindowPanels().filter((panel) => panel.panelId === 'moving')).toHaveLength(1)
    unsubscribe()
  })

  it.each(['report', 'upsert'] as const)('keeps transfer ownership when the source sends a late %s', (update) => {
    open(148, 'main', 'ws-A')
    open(149, 'dock', 'ws-A')
    const removed = vi.fn()
    const unsubscribe = subscribeWindowPanelRemoved(removed)
    const panel = report('late-source', 'browser', 'Web')
    setWindowPanels(148, [panel])
    expect(beginWindowPanelTransfer(panel.panelId)).toBe(true)
    if (update === 'report') setWindowPanels(148, [panel])
    else upsertWindowPanel(148, panel)
    setWindowPanels(148, [])
    expect(removed).not.toHaveBeenCalled()
    setWindowPanels(149, [panel])
    expect(removed).not.toHaveBeenCalled()
    // The destination's eventual close still releases ownership.
    setWindowPanels(149, [])
    expect(removed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ panelId: panel.panelId }))
    unsubscribe()
  })

  it('retains ownership when the destination reports before source removal', () => {
    open(150, 'main', 'ws-A')
    open(151, 'dock', 'ws-A')
    const removed = vi.fn()
    const unsubscribe = subscribeWindowPanelRemoved(removed)
    const panel = report('destination-first', 'browser', 'Web')
    setWindowPanels(150, [panel])
    expect(beginWindowPanelTransfer(panel.panelId)).toBe(true)
    setWindowPanels(151, [panel])
    setWindowPanels(150, [])
    expect(removed).not.toHaveBeenCalled()
    setWindowPanels(151, [])
    expect(removed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ panelId: panel.panelId }))
    unsubscribe()
  })

  it('AUX-2.2.08 aborting a failed transfer emits removal without a deadline', () => {
    open(147, 'main', 'ws-A')
    const removed = vi.fn()
    const unsubscribe = subscribeWindowPanelRemoved(removed)
    setWindowPanels(147, [report('failed-move', 'browser', 'Web')])
    beginWindowPanelTransfer('failed-move')
    setWindowPanels(147, [])
    expect(removed).not.toHaveBeenCalled()
    abortWindowPanelTransfer('failed-move')
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ panelId: 'failed-move' }))
    unsubscribe()
  })

  it('passes through the panel worktreeId so the overview can tint detached rows', () => {
    open(141, 'dock', 'ws-A')
    setWindowPanels(141, [
      { panelId: 'wt1', type: 'terminal', title: 'feature shell', workspaceId: 'ws-A', worktreeId: 'wt-feature' },
      { panelId: 'plain', type: 'terminal', title: 'plain shell', workspaceId: 'ws-A' },
    ])
    const byId = Object.fromEntries(getWindowPanels().map((p) => [p.panelId, p]))
    expect(byId.wt1.worktreeId).toBe('wt-feature')
    expect(byId.plain.worktreeId).toBeUndefined()
  })

  it('rebroadcasts when only a panel\'s worktreeId changes (re-tag)', () => {
    const main = open(1, 'main', 'ws-A')
    open(150, 'dock', 'ws-A')
    setWindowPanels(150, [{ panelId: 't', type: 'terminal', title: 'shell', workspaceId: 'ws-A', worktreeId: 'wt-a' }])
    const before = broadcastsTo(main).length
    setWindowPanels(150, [{ panelId: 't', type: 'terminal', title: 'shell', workspaceId: 'ws-A', worktreeId: 'wt-b' }])
    expect(broadcastsTo(main).length).toBeGreaterThan(before)
    const last = broadcastsTo(main).at(-1)!
    expect(last.find((p) => p.panelId === 't')?.worktreeId).toBe('wt-b')
  })

  // A reloaded window lists a workspace whose panels it hasn't loaded yet (one
  // not selected, a joined one waiting on its server, one being rebuilt): its
  // panels are still open, so it is named as not loaded rather than reported empty.
  it('keeps a not-loaded workspace\'s panels open, and reports a later close in it', () => {
    open(160, 'main', 'ws-A')
    const removed = vi.fn()
    const unsubscribe = subscribeWindowPanelRemoved(removed)
    const reported: string[][] = []
    const stopReports = subscribeWindowReport((_, ids) => reported.push([...ids].sort()))
    const inB = (panelId: string): WindowPanelReport => ({ ...report(panelId, 'cateAgent', 'Worker'), workspaceId: 'ws-B' })
    setWindowPanels(160, [report('a-editor', 'editor', 'Editor'), inB('b-worker'), inB('b-other')])

    setWindowPanels(160, [report('a-editor', 'editor', 'Editor')], ['ws-B'])
    expect(removed).not.toHaveBeenCalled()
    expect(getWindowPanels().map(panel => panel.panelId).sort()).toStrictEqual(['a-editor', 'b-other', 'b-worker'])
    expect(reported.at(-1)).toStrictEqual(['a-editor', 'b-other', 'b-worker'])

    // Part of it is back while the rest still loads: nothing is closed.
    setWindowPanels(160, [report('a-editor', 'editor', 'Editor'), inB('b-other')], ['ws-B'])
    expect(removed).not.toHaveBeenCalled()

    // Loaded, without the worker: that is a close.
    setWindowPanels(160, [report('a-editor', 'editor', 'Editor'), inB('b-other')])
    expect(removed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ panelId: 'b-worker', workspaceId: 'ws-B' }))
    // A close in a loaded workspace is reported while another one is not loaded.
    setWindowPanels(160, [inB('b-other')], ['ws-C'])
    expect(removed).toHaveBeenLastCalledWith(expect.objectContaining({ panelId: 'a-editor' }))
    stopReports()
    unsubscribe()
  })

  it('ignores a report from an untracked (unregistered) window', () => {
    setWindowPanels(999, [report('x', 'terminal', 'X')])
    expect(getWindowPanels()).toHaveLength(0)
  })

  it('broadcasts the shadow list to all windows, but only when it changes', () => {
    const main = open(1, 'main', 'ws-A')
    const dock = open(110, 'dock', 'ws-A')

    setWindowPanels(110, [report('t1', 'terminal', 'Terminal 1')])
    expect(broadcastsTo(main)).toHaveLength(1)
    expect(broadcastsTo(main)[0].map((p) => p.panelId)).toStrictEqual(['t1'])
    // The dock window is also a tracked window, so it receives the broadcast too.
    expect(broadcastsTo(dock)).toHaveLength(1)

    // Re-report IDENTICAL panels → signature unchanged → NO new broadcast.
    setWindowPanels(110, [report('t1', 'terminal', 'Terminal 1')])
    expect(broadcastsTo(main)).toHaveLength(1)

    // Change a title → signature changes → a fresh broadcast.
    setWindowPanels(110, [report('t1', 'terminal', 'Renamed')])
    expect(broadcastsTo(main)).toHaveLength(2)
    expect(broadcastsTo(main)[1][0].title).toBe('Renamed')
  })

  it('drops a window\'s panels and rebroadcasts when it closes', () => {
    const main = open(1, 'main', 'ws-A')
    const dock = open(120, 'dock', 'ws-A')
    setWindowPanels(120, [report('t1', 'terminal', 'Terminal 1')])
    expect(getWindowPanels()).toHaveLength(1)
    const before = broadcastsTo(main).length

    dock.fireClosed()

    expect(getWindowPanels()).toHaveLength(0)
    const after = broadcastsTo(main)
    expect(after).toHaveLength(before + 1)
    expect(after[after.length - 1]).toStrictEqual([])
  })

  it('reveals a panel by focusing its owner window and asking it to surface', () => {
    open(1, 'main', 'ws-A')
    const dock = open(130, 'dock', 'ws-A')
    setWindowPanels(130, [report('t1', 'terminal', 'Terminal 1')])

    expect(revealWindowPanel('t1')).toBe(true)
    expect(dock.focus).toHaveBeenCalled()
    const reveal = dock.sent.filter((m) => m.channel === REVEAL_PANEL_IN_WINDOW)
    expect(reveal).toHaveLength(1)
    expect(reveal[0].args[0]).toBe('t1')

    // Unknown panel → no-op, reported as not found.
    expect(revealWindowPanel('nope')).toBe(false)
  })

  it('reveals a requested durable chat only in its owning panel window', () => {
    const main = open(1, 'main', 'ws-A')
    const dock = open(131, 'dock', 'ws-A')
    setWindowPanels(131, [report('agent-panel', 'cateAgent', 'Investigator')])
    expect(revealWindowPanel('agent-panel', 'archived-chat')).toBe(true)
    expect(dock.sent.filter(message => message.channel === REVEAL_PANEL_IN_WINDOW)).toStrictEqual([
      { channel: REVEAL_PANEL_IN_WINDOW, args: ['agent-panel', 'archived-chat'] },
    ])
    expect(main.sent.some(message => message.channel === REVEAL_PANEL_IN_WINDOW)).toBe(false)
  })

  it('closes a panel by focusing its owner window and asking IT to run the close (behind its gates)', () => {
    open(1, 'main', 'ws-A')
    const dock = open(160, 'dock', 'ws-A')
    setWindowPanels(160, [report('t1', 'terminal', 'Terminal 1')])

    expect(closeWindowPanel('t1')).toBe(true)
    // Focused first so the owner's confirm dialogs are visible.
    expect(dock.focus).toHaveBeenCalled()
    const close = dock.sent.filter((m) => m.channel === CLOSE_PANEL_IN_WINDOW)
    expect(close).toHaveLength(1)
    expect(close[0].args[0]).toBe('t1')

    // Unknown panel → not found, nothing sent anywhere.
    expect(closeWindowPanel('nope')).toBe(false)
  })

  it('reloads a panel in its owner window, and tells other windows when a panel starts or stops supporting it', () => {
    const main = open(1, 'main', 'ws-A')
    const dock = open(162, 'dock', 'ws-A')
    setWindowPanels(162, [report('x1', 'extension', 'Notes')])
    const broadcasts = () => main.sent.filter(m => m.channel === WINDOW_PANELS_CHANGED).length
    const before = broadcasts()
    setWindowPanels(162, [{ ...report('x1', 'extension', 'Notes'), canReload: true }])
    expect(broadcasts()).toBe(before + 1)

    expect(reloadWindowPanel('x1')).toBe(true)
    expect(dock.focus).toHaveBeenCalled()
    expect(dock.sent.filter(m => m.channel === RELOAD_PANEL_IN_WINDOW)).toStrictEqual([{ channel: RELOAD_PANEL_IN_WINDOW, args: ['x1'] }])
    expect(reloadWindowPanel('nope')).toBe(false)
  })

  it('closeWindowPanel returns false when the owning window died without a clean close', () => {
    const dock = open(161, 'dock', 'ws-A')
    setWindowPanels(161, [report('t2', 'terminal', 'Terminal 2')])
    expect(getWindowPanels()).toHaveLength(1)

    // The window is destroyed but 'closed' never fired, so the union still
    // holds its stale report — closeWindowPanel must not target a dead window.
    dock.destroyed = true

    expect(closeWindowPanel('t2')).toBe(false)
    expect(dock.sent.filter((m) => m.channel === CLOSE_PANEL_IN_WINDOW)).toHaveLength(0)
    expect(dock.focus).not.toHaveBeenCalled()
  })

  it('does NOT drive discovery from the dock session-persistence sync', () => {
    const main = open(1, 'main', 'ws-A')
    open(150, 'dock', 'ws-A')
    const before = broadcastsTo(main).length

    // Session-persistence syncs update windowRegistry state but must not touch
    // the discovery union (that comes only from WINDOW_PANELS_REPORT).
    setDockWindowState(150, {
      dockState: { zones: {} } as never,
      panels: { t1: { id: 't1', type: 'terminal', title: 'Terminal 1', isDirty: false } as PanelState },
      canvasStates: {},
    })

    expect(broadcastsTo(main)).toHaveLength(before)
    expect(getWindowPanels()).toHaveLength(0)
  })
})

test('retains all hosted chat identities through full reports and immediate upserts', () => {
  const w = makeWin(909)
  registerWindow(w.win, 'main')
  const panel: WindowPanelReport = { panelId: 'host', type: 'cateAgent', title: 'Worker', workspaceId: 'ws', hostedActorIds: ['worker', 'manual-chat'], hostedChatCount: 2 }
  setWindowPanels(909, [panel])
  expect(getWindowPanels().find(p => p.panelId === 'host')).toMatchObject({ hostedActorIds: ['worker', 'manual-chat'], hostedChatCount: 2 })
  upsertWindowPanel(909, { ...panel, hostedActorIds: ['worker'], hostedChatCount: 1 })
  expect(getWindowPanels().find(p => p.panelId === 'host')).toMatchObject({ hostedActorIds: ['worker'], hostedChatCount: 1 })
})

test('T-U-046 keeps an extension panel\'s item, and the record it was opened at when it has one, in complete reports and immediate upserts', () => {
  open(902, 'main')
  setWindowPanels(902, [
    { panelId: 'at-record', workspaceId: 'ws', type: 'extension', title: 'Vendor renewal', focused: false, extensionId: 'notes-fixture', extensionItemId: 'itm_1a2b3c', extensionRecordId: 'note_8b10e4' },
    { panelId: 'plain', workspaceId: 'ws', type: 'extension', title: 'Q1 planning', focused: false, extensionId: 'notes-fixture', extensionItemId: 'itm_4d5e6f' },
  ])
  expect(getWindowPanels().find(panel => panel.panelId === 'at-record')).toMatchObject({ extensionItemId: 'itm_1a2b3c', extensionRecordId: 'note_8b10e4' })
  expect(getWindowPanels().find(panel => panel.panelId === 'plain')).not.toHaveProperty('extensionRecordId')
  upsertWindowPanel(902, { panelId: 'upserted', workspaceId: 'ws', type: 'extension', title: 'Pilots', focused: false, extensionId: 'notes-fixture', extensionItemId: 'itm_7a8b9c', extensionRecordId: 'note_000001' })
  expect(getWindowPanels().find(panel => panel.panelId === 'upserted')?.extensionRecordId).toBe('note_000001')
})

test('retains board/map surface identity in complete reports and immediate upserts', () => {
  open(901, 'main')
  setWindowPanels(901, [{ panelId: 'board', workspaceId: 'ws', type: 'kanban', title: 'Board', focused: false, boardId: 'brd_surface' }])
  expect(getWindowPanels().find(panel => panel.panelId === 'board')?.boardId).toBe('brd_surface')
  upsertWindowPanel(901, { panelId: 'map', workspaceId: 'ws', type: 'map', title: 'Map', focused: false, mapId: 'map_surface' })
  expect(getWindowPanels().find(panel => panel.panelId === 'map')?.mapId).toBe('map_surface')
})
