// Phase 23 Remote Connection, REQ-020 AC5 / INV-12 / §7.2 item 6
// (Test Plan T-U-23.1.42, T-U-23.1.43, T-U-23.1.44).
// The carry puts back, at every level of workspace.json and session.json, the
// fields a newer release wrote and this release doesn't know, while what the
// save deleted stays deleted.
import { describe, it, expect, test } from 'vitest'
import type { CanvasSection, Point } from '../shared/types'
import { carryUnknownSessionFields, carryUnknownWorkspaceFields, parseExisting, struct } from './carryUnknownFields'
import { sessionFile, workspaceFile } from './newerReleaseFiles.test-support'

type Json = Record<string, any>  

const carryWs = (incoming: Json, existing: unknown): Json => carryUnknownWorkspaceFields(incoming as never, existing)
const carrySess = (incoming: Json, existing: unknown): Json => carryUnknownSessionFields(incoming as never, existing)
const futures = (value: unknown): string[] => JSON.stringify(value).match(/"future_[^"]+"/g) ?? []

describe('T-U-23.1.42 workspace.json: unknown fields kept at every level', () => {
  it('T-U-23.1.42 a rebuild with no unknown fields saved over a newer release\'s file comes out as that file', () => {
    const saved = carryWs(workspaceFile(false), workspaceFile(true))
    expect(saved).toStrictEqual(workspaceFile(true))
    expect(futures(saved)).toHaveLength(futures(workspaceFile(true)).length)
  })

  it('T-U-23.1.42 each nested structure keeps its own fields: dock state, zones, layout tree, tabs, PDF window, search, sections, node geometry and node layout', () => {
    const saved = carryWs(workspaceFile(false), workspaceFile(true))
    expect(saved.dockState['future_ws-dockState']).toBe('at-ws-dockState')
    expect(saved.dockState.zones.center['future_zone-center']).toBe('at-zone-center')
    expect(saved.dockState.zones.center.layout['future_ws-root']).toBe('at-ws-root')
    expect(saved.dockState.zones.center.layout.children[1]['future_ws-stack-canvas']).toBe('at-ws-stack-canvas')
    expect(saved.panels.browser.tabs.map((tab: Json) => tab[`future_${tab.id}`])).toStrictEqual(['at-tab-1', 'at-tab-2'])
    expect(saved.panels.pdf.pdfPagesWindow.bounds['future_ws-pdf-bounds']).toBe('at-ws-pdf-bounds')
    expect(saved.panels.search.search['future_ws-search']).toBe('at-ws-search')
    expect(saved.canvases.canvas.viewportOffset['future_canvas-viewport']).toBe('at-canvas-viewport')
    expect(saved.canvases.canvas.sections[1].bounds['future_section-2-bounds']).toBe('at-section-2-bounds')
    const node = saved.canvases.canvas.canvasNodes['node-2']
    expect(node.size['future_node-2-size']).toBe('at-node-2-size')
    expect(node.preMaximizeOrigin['future_node-2-preMaxOrigin']).toBe('at-node-2-preMaxOrigin')
    expect(node.dockLayout.children[0]['future_node-2-stack-a']).toBe('at-node-2-stack-a')
  })

  it('T-U-23.1.42 known values the save changed are the save\'s', () => {
    const rebuilt = workspaceFile(false)
    rebuilt.panels.browser.tabs[0].title = 'Changed'
    rebuilt.canvases.canvas.canvasNodes['node-1'].origin.x = 99
    rebuilt.dockState.zones.center.layout.ratios = [0.5, 0.5]
    const saved = carryWs(rebuilt, workspaceFile(true))
    expect(saved.panels.browser.tabs[0]).toMatchObject({ title: 'Changed', 'future_tab-1': 'at-tab-1' })
    expect(saved.canvases.canvas.canvasNodes['node-1'].origin).toMatchObject({ x: 99, 'future_node-1-origin': 'at-node-1-origin' })
    expect(saved.dockState.zones.center.layout.ratios).toStrictEqual([0.5, 0.5])
  })
})

describe('T-U-23.1.43 session.json: unknown fields kept at every level', () => {
  it('T-U-23.1.43 a rebuild with no unknown fields saved over a newer release\'s file comes out as that file', () => {
    const saved = carrySess(sessionFile(false), sessionFile(true))
    expect(saved).toStrictEqual(sessionFile(true))
    expect(futures(saved)).toHaveLength(futures(sessionFile(true)).length)
  })

  it('T-U-23.1.43 agent session, coding-agent run and its follow-ups, worktrees, connection and its addresses keep their own fields', () => {
    const saved = carrySess(sessionFile(false), sessionFile(true))
    expect(saved.panels.term.agentSession['future_term-agentSession']).toBe('at-term-agentSession')
    expect(saved.panels.term.codingAgentRun['future_term-run']).toBe('at-term-run')
    expect(saved.panels.term.codingAgentRun.followUps[1]['future_term-followUp-2']).toBe('at-term-followUp-2')
    expect(saved.worktrees[1]['future_wt-2']).toBe('at-wt-2')
    expect(saved.connection.future_connection).toBe('at-connection')
    expect(saved.connection.addresses[1]['future_address-2']).toBe('at-address-2')
  })

  it('T-U-23.1.43 dock windows keep theirs, down to each window\'s panels, dock layout, canvas nodes and sections', () => {
    const saved = carrySess(sessionFile(false), sessionFile(true))
    const second = saved.dockWindows[1]
    expect(second['future_window-second']).toBe('at-window-second')
    expect(second.bounds['future_window-second-bounds']).toBe('at-window-second-bounds')
    expect(second.dockState.zones.center.layout['future_second-center-stack']).toBe('at-second-center-stack')
    const panel = second.panels['second-panel']
    expect(panel['future_panelState-second-panel']).toBe('at-panelState-second-panel')
    expect(panel.tabs[0]['future_second-panel-tab']).toBe('at-second-panel-tab')
    expect(panel.workerIdentity['future_second-panel-workerIdentity']).toBe('at-second-panel-workerIdentity')
    expect(panel.codingAgentLaunch['future_second-panel-launch']).toBe('at-second-panel-launch')
    const canvas = second.canvasStates['second-canvas']
    expect(canvas.nodes['second-node'].dockLayout['future_second-node-split']).toBe('at-second-node-split')
    expect(canvas.sections[0]['future_second-section']).toBe('at-second-section')
  })
})

describe('T-U-23.1.44 carry edge cases: deletions, removed items, id-less arrays, changed identity, bad shapes', () => {
  it('T-U-23.1.44 a known nested field the save left out stays out', () => {
    const existing = workspaceFile(true)
    existing.panels.browser.tabs[0].favicon = 'https://example.test/icon.png'
    existing.panels.browser.tabs[0].pinned = true
    existing.panels.pdf.pdfPagesWindow.auto = true
    existing.canvases.canvas.canvasNodes['node-1'].isPinned = true
    const sessionOnDisk = sessionFile(true)
    sessionOnDisk.panels.term.codingAgentRun.endedAt = 9
    sessionOnDisk.connection.serverName = 'Old name'
    const saved = carryWs(workspaceFile(false), existing)
    expect(saved.panels.browser.tabs[0]).not.toHaveProperty('favicon')
    expect(saved.panels.browser.tabs[0]).not.toHaveProperty('pinned')
    expect(saved.panels.pdf.pdfPagesWindow).not.toHaveProperty('auto')
    expect(saved.canvases.canvas.canvasNodes['node-1']).not.toHaveProperty('isPinned')
    const session = carrySess(sessionFile(false), sessionOnDisk)
    expect(session.panels.term.codingAgentRun).not.toHaveProperty('endedAt')
    expect(session.connection).not.toHaveProperty('serverName')
  })

  it('T-U-23.1.44 the retired node marker is not reintroduced', () => {
    const existing = workspaceFile(true)
    existing.canvases.canvas.canvasNodes['node-1'].fittedToContents = true
    expect(carryWs(workspaceFile(false), existing).canvases.canvas.canvasNodes['node-1']).not.toHaveProperty('fittedToContents')
  })

  it('T-U-23.1.44 removed items are not brought back: tabs, sections, nodes, panels, layout nodes, worktrees, dock windows, follow-ups, addresses', () => {
    const rebuilt = workspaceFile(false)
    rebuilt.panels.browser.tabs.splice(1, 1)
    rebuilt.canvases.canvas.sections.splice(1, 1)
    delete rebuilt.canvases.canvas.canvasNodes['node-2']
    delete rebuilt.panels.search
    rebuilt.canvases.canvas.canvasNodes['node-1'].dockLayout.children.splice(1, 1)
    const saved = carryWs(rebuilt, workspaceFile(true))
    expect(saved.panels.browser.tabs).toHaveLength(1)
    expect(saved.canvases.canvas.sections).toHaveLength(1)
    expect(Object.keys(saved.canvases.canvas.canvasNodes)).toStrictEqual(['node-1'])
    expect(Object.keys(saved.panels)).not.toContain('search')
    expect(saved.canvases.canvas.canvasNodes['node-1'].dockLayout.children).toHaveLength(1)
    expect(JSON.stringify(saved)).not.toMatch(/at-(tab-2|section-2|node-2|ws-search|node-1-stack-b)/)

    const session = sessionFile(false)
    session.worktrees.splice(0, 1)
    session.dockWindows.splice(0, 1)
    session.panels.term.codingAgentRun.followUps.splice(0, 1)
    session.connection.addresses.splice(0, 1)
    const savedSession = carrySess(session, sessionFile(true))
    expect(savedSession.worktrees).toHaveLength(1)
    expect(savedSession.dockWindows).toHaveLength(1)
    expect(JSON.stringify(savedSession)).not.toMatch(/at-(wt-1|window-first|first-|term-followUp-1|address-1)/)
  })

  it('T-U-23.1.44 a layout node keeps its fields when it moves elsewhere in the tree (matched by id, not position)', () => {
    const rebuilt = workspaceFile(false)
    // The split collapses: its second stack becomes the zone's whole layout.
    rebuilt.dockState.zones.center.layout = rebuilt.dockState.zones.center.layout.children[1]
    const saved = carryWs(rebuilt, workspaceFile(true))
    expect(saved.dockState.zones.center.layout).toMatchObject({ id: 'ws-stack-canvas', 'future_ws-stack-canvas': 'at-ws-stack-canvas' })
    expect(JSON.stringify(saved.dockState.zones.center)).not.toContain('at-ws-root')
  })

  it('T-U-23.1.44 id-less arrays match by their identifying fields, whatever the order; an item that changed carries nothing', () => {
    const session = sessionFile(false)
    session.dockWindows.reverse()
    session.connection.addresses.reverse()
    session.panels.term.codingAgentRun.followUps.reverse()
    session.panels.term.codingAgentRun.followUps[1].prompt = 'Reworded'
    const saved = carrySess(session, sessionFile(true))
    expect(saved.dockWindows.map((w: Json) => Object.keys(w).find(k => k.startsWith('future_window')))).toStrictEqual(['future_window-second', 'future_window-first'])
    expect(saved.connection.addresses[0]['future_address-2']).toBe('at-address-2')
    expect(saved.panels.term.codingAgentRun.followUps[0]['future_term-followUp-2']).toBe('at-term-followUp-2')
    expect(futures(saved.panels.term.codingAgentRun.followUps[1])).toStrictEqual([])
  })

  it('T-U-23.1.44 a dock window whose panels are all new is a new window and carries nothing', () => {
    const session = sessionFile(false)
    session.dockWindows = [{ ...session.dockWindows[0], panels: { other: { id: 'other', type: 'editor', title: 'x' } } }]
    const saved = carrySess(session, sessionFile(true))
    expect(futures(saved.dockWindows)).toStrictEqual([])
  })

  it('T-U-23.1.44 a sub-object that now names something else carries nothing: another run, agent session, server, connection kind, layout node type', () => {
    const session = sessionFile(false)
    session.panels.term.codingAgentRun.id = 'another-run'
    session.panels.term.agentSession.sessionId = 'another-session'
    session.connection.runtimeId = 'rt-2'
    const saved = carrySess(session, sessionFile(true))
    expect(futures(saved.panels.term.codingAgentRun)).toStrictEqual([])
    expect(futures(saved.panels.term.agentSession)).toStrictEqual([])
    expect(futures(saved.connection)).toStrictEqual([])
    expect(saved.panels.term['future_session-term']).toBe('at-session-term')

    const local = sessionFile(false)
    local.connection = { kind: 'local' }
    expect(carrySess(local, sessionFile(true)).connection).toStrictEqual({ kind: 'local' })

    const rebuilt = workspaceFile(false)
    rebuilt.dockState.zones.center.layout = { type: 'tabs', id: 'ws-root', panelIds: ['browser'], activeIndex: 0 }
    const ws = carryWs(rebuilt, workspaceFile(true))
    expect(ws.dockState.zones.center.layout).toStrictEqual({ type: 'tabs', id: 'ws-root', panelIds: ['browser'], activeIndex: 0 })
  })

  it('T-U-23.1.44 a field the save already holds keeps the save\'s value; the dock window\'s live id, written without a name in its type, is never carried', () => {
    const rebuilt = workspaceFile(false)
    rebuilt.panels.browser.tabs[0]['future_tab-1'] = 'from-the-save'
    expect(carryWs(rebuilt, workspaceFile(true)).panels.browser.tabs[0]['future_tab-1']).toBe('from-the-save')

    const onDisk = sessionFile(true)
    onDisk.dockWindows[0].windowId = 7
    onDisk.dockWindows[1].windowId = 8
    const saving = sessionFile(false)
    saving.dockWindows[0].windowId = 12
    const saved = carrySess(saving, onDisk)
    expect(saved.dockWindows[0].windowId).toBe(12)
    expect(saved.dockWindows[1]).not.toHaveProperty('windowId')
  })

  it('T-U-23.1.44 a dock window is matched to the one on disk sharing the most of its panels', () => {
    const onDisk = sessionFile(true)
    onDisk.dockWindows[0].panels.moved = {}
    onDisk.dockWindows[1].panels = { ...onDisk.dockWindows[1].panels, a: {}, b: {} }
    // `moved` went from the first window to the second, which still holds its other three panels.
    const saving = sessionFile(false)
    saving.dockWindows[1].panels = { ...saving.dockWindows[1].panels, a: {}, b: {}, moved: {} }
    saving.dockWindows.reverse()
    const saved = carrySess(saving, onDisk)
    expect(saved.dockWindows[0]['future_window-second']).toBe('at-window-second')
    expect(saved.dockWindows[1]['future_window-first']).toBe('at-window-first')
  })

  it('T-U-23.1.44 malformed or unexpected shapes on disk carry nothing at that level and never throw', () => {
    const existing = workspaceFile(true)
    existing.panels.browser.tabs = { 'tab-1': { 'future_tab-1': 'x' } }
    existing.canvases.canvas.sections = 'not a list'
    existing.canvases.canvas.canvasNodes['node-1'] = 42
    existing.dockState.zones.center = null
    existing.canvases.canvas.canvasNodes['node-2'].dockLayout = [1, 2]
    const saved = carryWs(workspaceFile(false), existing)
    expect(futures(saved.panels.browser.tabs)).toStrictEqual([])
    expect(futures(saved.canvases.canvas.sections)).toStrictEqual([])
    expect(futures(saved.canvases.canvas.canvasNodes['node-1'])).toStrictEqual([])
    expect(futures(saved.dockState.zones.center)).toStrictEqual([])
    expect(futures(saved.canvases.canvas.canvasNodes['node-2'].dockLayout)).toStrictEqual([])
    // Levels that still match keep theirs.
    expect(saved.panels.browser['future_panel-browser']).toBe('at-panel-browser')
    expect(saved.canvases.canvas.canvasNodes['node-2']['future_node-2']).toBe('at-node-2')

    const rebuilt = workspaceFile(false)
    rebuilt.panels.browser.tabs.push('not a tab', null)
    expect(() => carryWs(rebuilt, workspaceFile(true))).not.toThrow()
  })

  it('T-U-23.1.44 nothing is carried when the file is absent, unreadable or not an object', () => {
    for (const raw of [null, undefined, '', '{ not json', '[1, 2]', '"text"', 'null']) {
      const existing = parseExisting(raw)
      expect(carryWs(workspaceFile(false), existing)).toStrictEqual(workspaceFile(false))
      expect(carrySess(sessionFile(false), existing)).toStrictEqual(sessionFile(false))
    }
  })

  it('T-U-23.1.44 the saved object passed in is not changed', () => {
    const rebuilt = workspaceFile(false)
    carryWs(rebuilt, workspaceFile(true))
    expect(rebuilt).toStrictEqual(workspaceFile(false))
  })
})

// T-U-23.1.44 (build-time): each shape must list every field of its type and
// give a nested shape for every field holding an object. `npm run typecheck`
// fails if either line below compiles.
export function shapesMustBeComplete(): void {
  // @ts-expect-error `y` is a field of Point and is not listed.
  struct<Point>({ x: true }, {})
  // @ts-expect-error `bounds` holds an object and has no nested shape.
  struct<CanvasSection>({ id: true, name: true, bounds: true, colorKey: true, appearance: true, memberNodeIds: true }, {})
}

test('T-I-26.2.02 carries newer quick chat geometry by chat id across reordering',()=>{
  const panel=(quickChats:unknown[])=>({panels:{term:{quickChats}}})
  const a={chatId:'a',size:{w:300,h:400}}
  const b={chatId:'b'}
  const saved=carrySess(panel([b,a]),panel([{...a,size:{...a.size,future_scale:2}},b]))
  expect(saved.panels.term.quickChats[1].size.future_scale).toBe(2)
})
