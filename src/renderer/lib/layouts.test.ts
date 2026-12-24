// @vitest-environment jsdom
// =============================================================================
// Tests for applying saved layouts to a canvas.
//
// Regression: a saved layout used to be rebuilt onto the workspace's PRIMARY
// (center) canvas regardless of which canvas the load targeted — restored panels
// also came back at default sizes, and `agent` panels were silently dropped.
// These tests pin the corrected behavior: panels land on the TARGET canvas at
// their saved origin + size, agents survive, and a non-empty target is cleared
// first.
// =============================================================================
// Test Plans: always-on-server-fixes §4.4.1, sections-and-arranging-execution §4.6

import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { useAppStore } from '../stores/appStore'
import { releaseCanvasStoreForPanel } from '../stores/canvasStore'
import {
  ensureCanvasOpsForPanel,
} from './workspace/canvasAccess'
import {
  getOrCreateWorkspaceDockStore,
  releaseWorkspaceDockStore,
} from './workspace/dockRegistry'
import { setActivePanel } from './activePanel'
import { buildLayoutSnapshot, loadLayoutIntoActiveCanvas, loadLayoutIntoCanvas, savedLayoutPanel, type LayoutSnapshot } from './layouts'
import type { PanelState, PanelType } from '../../shared/types'
import { lockedConflict } from '../../shared/canvasGeometry'
import { owner, planMembership } from '../../shared/canvasSections'
import { formatLocator } from '../../shared/runtimeLocator'

const WS = 'ws-layout'
const PRIMARY = 'canvas-primary'
const TARGET = 'canvas-target'

interface LayoutNodeInput {
  panelType: PanelType
  origin: { x: number; y: number }
  size: { width: number; height: number }
}

function snapshot(nodes: LayoutNodeInput[]): LayoutSnapshot {
  const canvasNodes: LayoutSnapshot['canvas']['nodes'] = {}
  const panels: LayoutSnapshot['panels'] = {}
  nodes.forEach((input, index) => {
    const panelId = `saved-panel-${index}`
    const nodeId = `saved-node-${index}`
    panels[panelId] = {
      id: panelId,
      type: input.panelType,
      title: input.panelType,
      isDirty: false, owner: null, creatorActorId: 'human:process',
    }
    canvasNodes[nodeId] = {
      id: nodeId,
      origin: input.origin,
      size: input.size,
      zOrder: index,
      creationIndex: index,
      dockLayout: { type: 'tabs', id: `saved-stack-${index}`, panelIds: [panelId], activeIndex: 0 },
    }
  })
  return {
    version: 1,
    canvas: { nodes: canvasNodes, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } },
    panels,
  }
}

function mockLayout(snap: LayoutSnapshot) {
  ;(window as any).electronAPI = { layoutLoad: vi.fn().mockResolvedValue(snap) }
}

beforeEach(() => {
  ;(window as any).electronAPI = {}
  useAppStore.setState({
    selectedWorkspaceId: WS,
    workspaces: [
      {
        id: WS,
        rootPath: '/repo',
        panels: {
          [PRIMARY]: { id: PRIMARY, type: 'canvas', title: 'Canvas' },
          [TARGET]: { id: TARGET, type: 'canvas', title: 'Canvas 2' },
        },
      },
    ],
  } as any)
  // Dock PRIMARY into the center zone so it resolves as the workspace's primary
  // canvas — the canvas restored nodes would WRONGLY land on before the fix.
  getOrCreateWorkspaceDockStore(WS).getState().dockPanel(PRIMARY, 'center')
  ensureCanvasOpsForPanel(PRIMARY)
  ensureCanvasOpsForPanel(TARGET)
})

afterEach(() => {
  releaseCanvasStoreForPanel(PRIMARY)
  releaseCanvasStoreForPanel(TARGET)
  releaseWorkspaceDockStore(WS)
  setActivePanel(null)
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' } as any)
  vi.restoreAllMocks()
})

describe(loadLayoutIntoCanvas, () => {
  it('opens saved Markdown editors in preview, while leaving other editors unchanged', async () => {
    const snap = snapshot(['notes.MD', 'guide.mdx', 'code.ts'].map(() => ({ panelType: 'editor' as const, origin: { x: 0, y: 0 }, size: { width: 300, height: 200 } })))
    Object.values(snap.panels).forEach((panel, index) => {
      panel.filePath = ['/repo/notes.MD', '/repo/guide.mdx', '/repo/code.ts'][index]
      panel.markdownPreview = false
    })
    mockLayout(snap)
    await loadLayoutIntoCanvas('L', WS, TARGET, ensureCanvasOpsForPanel(TARGET).storeApi)
    const panels = Object.values(useAppStore.getState().getWorkspace(WS)!.panels)
    expect(panels.find(p => p.filePath === '/repo/notes.MD')?.markdownPreview).toBe(true)
    expect(panels.find(p => p.filePath === '/repo/guide.mdx')?.markdownPreview).toBe(true)
    expect(panels.find(p => p.filePath === '/repo/code.ts')?.markdownPreview).toBe(false)
    expect(snap.panels['saved-panel-0'].markdownPreview).toBe(false)
  })
  it('routes restored panels onto the TARGET canvas, not the workspace primary', async () => {
    mockLayout(
      snapshot([{ panelType: 'terminal', origin: { x: 100, y: 100 }, size: { width: 300, height: 200 } }]),
    )
    const targetStore = ensureCanvasOpsForPanel(TARGET).storeApi
    const primaryStore = ensureCanvasOpsForPanel(PRIMARY).storeApi

    const ok = await loadLayoutIntoCanvas('L', WS, TARGET, targetStore)

    expect(ok).toBe(true)
    expect(Object.values(targetStore.getState().nodes)).toHaveLength(1)
    expect(Object.values(primaryStore.getState().nodes)).toHaveLength(0)
  })

  it('restores each panel at its saved origin and size', async () => {
    mockLayout(
      snapshot([{ panelType: 'terminal', origin: { x: 120, y: 80 }, size: { width: 360, height: 240 } }]),
    )
    const targetStore = ensureCanvasOpsForPanel(TARGET).storeApi

    await loadLayoutIntoCanvas('L', WS, TARGET, targetStore)

    const node = Object.values(targetStore.getState().nodes)[0]
    expect(node.origin).toStrictEqual({ x: 120, y: 80 })
    expect(node.size).toStrictEqual({ width: 360, height: 240 })
  })

  it('recreates agent panels instead of dropping them', async () => {
    mockLayout(
      snapshot([{ panelType: 'cateAgent', origin: { x: 200, y: 200 }, size: { width: 400, height: 300 } }]),
    )
    const targetStore = ensureCanvasOpsForPanel(TARGET).storeApi

    await loadLayoutIntoCanvas('L', WS, TARGET, targetStore)

    const nodes = Object.values(targetStore.getState().nodes)
    expect(nodes).toHaveLength(1)
    const panelId = nodes[0].dockLayout.type === 'tabs' ? nodes[0].dockLayout.panelIds[0] : ''
    const ws = useAppStore.getState().workspaces.find((w) => w.id === WS)
    expect(ws?.panels[panelId]?.type).toBe('cateAgent')
  })

  it('clears the target canvas (and its panel records) before applying', async () => {
    const targetStore = ensureCanvasOpsForPanel(TARGET).storeApi
    // Pre-seed an existing editor panel on the target canvas.
    useAppStore
      .getState()
      .createEditor(WS, undefined, { x: 0, y: 0 }, { target: 'canvas', canvasPanelId: TARGET })
    expect(Object.values(targetStore.getState().nodes)).toHaveLength(1)
    const staleLayout = Object.values(targetStore.getState().nodes)[0].dockLayout
    const stalePanelId = staleLayout.type === 'tabs' ? staleLayout.panelIds[0] : ''

    mockLayout(
      snapshot([{ panelType: 'terminal', origin: { x: 100, y: 100 }, size: { width: 300, height: 200 } }]),
    )
    await loadLayoutIntoCanvas('L', WS, TARGET, targetStore)

    const nodes = Object.values(targetStore.getState().nodes)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].dockLayout.type === 'tabs' && nodes[0].dockLayout.panelIds[0]).not.toBe(stalePanelId)
    const ws = useAppStore.getState().workspaces.find((w) => w.id === WS)
    expect(ws?.panels[stalePanelId]).toBeUndefined()
  })

  it('returns false when the layout does not exist', async () => {
    ;(window as any).electronAPI = { layoutLoad: vi.fn().mockResolvedValue(null) }
    const targetStore = ensureCanvasOpsForPanel(TARGET).storeApi

    const ok = await loadLayoutIntoCanvas('missing', WS, TARGET, targetStore)

    expect(ok).toBe(false)
  })
})

describe(loadLayoutIntoActiveCanvas, () => {
  it('loads into the active canvas (not the workspace primary)', async () => {
    // Make TARGET the active canvas; PRIMARY remains the workspace primary.
    setActivePanel(TARGET)
    mockLayout(
      snapshot([{ panelType: 'terminal', origin: { x: 140, y: 60 }, size: { width: 320, height: 220 } }]),
    )
    const targetStore = ensureCanvasOpsForPanel(TARGET).storeApi
    const primaryStore = ensureCanvasOpsForPanel(PRIMARY).storeApi

    const ok = await loadLayoutIntoActiveCanvas('L')

    expect(ok).toBe(true)
    expect(Object.values(targetStore.getState().nodes)).toHaveLength(1)
    expect(Object.values(primaryStore.getState().nodes)).toHaveLength(0)
  })

  it('falls back to the workspace primary canvas when no panel is active', async () => {
    setActivePanel(null)
    mockLayout(
      snapshot([{ panelType: 'terminal', origin: { x: 100, y: 100 }, size: { width: 300, height: 200 } }]),
    )
    const targetStore = ensureCanvasOpsForPanel(TARGET).storeApi
    const primaryStore = ensureCanvasOpsForPanel(PRIMARY).storeApi

    const ok = await loadLayoutIntoActiveCanvas('L')

    expect(ok).toBe(true)
    expect(Object.values(primaryStore.getState().nodes)).toHaveLength(1)
    expect(Object.values(targetStore.getState().nodes)).toHaveLength(0)
  })
})

// Always-On Server Fixes REQ-009 AC3 with S2 REQ-022: a saved layout opens the same files on every
// screen of a workspace. Test Plan: always-on-server-fixes §4.4.1
describe('T-U-23.3.26 a saved layout\'s paths', () => {
  const SERVER_ROOT = '/Users/made-up/serve/workspace'
  const joined = (path: string) => formatLocator({ runtimeId: 'srv_made_up', path })
  const setRoot = (rootPath: string) => useAppStore.setState({
    workspaces: useAppStore.getState().workspaces.map((ws) => ws.id === WS ? { ...ws, rootPath } : ws),
  } as any)
  /** Three saved panels: a PDF, a Markdown editor, a terminal in a sub-folder, and a terminal with no path. */
  function pathSnapshot(paths: { pdf: string; md: string; cwd: string }): LayoutSnapshot {
    const snap = snapshot([
      { panelType: 'document', origin: { x: 0, y: 0 }, size: { width: 300, height: 200 } },
      { panelType: 'editor', origin: { x: 400, y: 0 }, size: { width: 300, height: 200 } },
      { panelType: 'terminal', origin: { x: 0, y: 300 }, size: { width: 300, height: 200 } },
      { panelType: 'terminal', origin: { x: 400, y: 300 }, size: { width: 300, height: 200 } },
    ])
    Object.assign(snap.panels['saved-panel-0'], { filePath: paths.pdf, documentType: 'pdf' })
    snap.panels['saved-panel-1'].filePath = paths.md
    snap.panels['saved-panel-2'].cwd = paths.cwd
    return snap
  }
  const loadedPanels = async () => {
    await loadLayoutIntoCanvas('L', WS, TARGET, ensureCanvasOpsForPanel(TARGET).storeApi)
    const panels = Object.values(useAppStore.getState().getWorkspace(WS)!.panels).filter((p) => p.type !== 'canvas')
    const byType = (type: PanelType) => panels.filter((p) => p.type === type)
    const terminals = byType('terminal')
    return { pdf: byType('document')[0], md: byType('editor')[0], cwdTerminal: terminals.find((p) => p.cwd), plainTerminal: terminals.find((p) => !p.cwd), count: terminals.length }
  }

  it('T-U-23.3.26 saved on the server, loaded on a joined screen: each file and working directory is a locator on the server', async () => {
    setRoot(joined(SERVER_ROOT))
    mockLayout(pathSnapshot({ pdf: `${SERVER_ROOT}/made up.pdf`, md: `${SERVER_ROOT}/notes.md`, cwd: `${SERVER_ROOT}/sub` }))
    const loaded = await loadedPanels()
    expect(loaded.pdf.filePath).toBe(joined(`${SERVER_ROOT}/made up.pdf`))
    expect(loaded.md.filePath).toBe(joined(`${SERVER_ROOT}/notes.md`))
    expect(loaded.md.markdownPreview).toBe(true)
    expect(loaded.cwdTerminal?.cwd).toBe(joined(`${SERVER_ROOT}/sub`))
    expect(loaded.count).toBe(2)
    expect(loaded.plainTerminal?.filePath).toBeUndefined()
    expect(loaded.plainTerminal?.cwd).toBeUndefined()
  })

  it('T-U-23.3.26 loaded in a local workspace: plain paths are kept, and a locator a joined screen kept becomes the server\'s plain path', async () => {
    setRoot(SERVER_ROOT)
    mockLayout(pathSnapshot({ pdf: `${SERVER_ROOT}/made up.pdf`, md: joined(`${SERVER_ROOT}/notes.md`), cwd: joined(`${SERVER_ROOT}/sub`) }))
    const loaded = await loadedPanels()
    expect(loaded.pdf.filePath).toBe(`${SERVER_ROOT}/made up.pdf`)
    expect(loaded.md.filePath).toBe(`${SERVER_ROOT}/notes.md`)
    expect(loaded.cwdTerminal?.cwd).toBe(`${SERVER_ROOT}/sub`)
    expect(loaded.plainTerminal?.cwd).toBeUndefined()
  })

  it('T-U-23.3.26 saved on a joined screen: the server\'s plain paths are kept, search results too; a panel with no path is unchanged', () => {
    const root = joined(SERVER_ROOT)
    const editor = { id: 'e', type: 'editor', title: 'notes.md', isDirty: false, owner: null, creatorActorId: 'human:process', filePath: joined(`${SERVER_ROOT}/notes.md`) } as PanelState
    expect(savedLayoutPanel(editor, root).filePath).toBe(`${SERVER_ROOT}/notes.md`)
    const search = {
      id: 's', type: 'search', title: 'Search', isDirty: false, owner: null, creatorActorId: 'human:process',
      search: { workspaceId: WS, query: 'made up', results: { hits: [{ path: joined(`${SERVER_ROOT}/a.md`) }], stats: { failures: [{ path: joined(`${SERVER_ROOT}/b.md`) }] } } },
    } as unknown as PanelState
    const saved = savedLayoutPanel(search, root)
    expect(saved.search?.results?.hits[0].path).toBe(`${SERVER_ROOT}/a.md`)
    expect(saved.search?.results?.stats.failures[0].path).toBe(`${SERVER_ROOT}/b.md`)
    const terminal = { id: 't', type: 'terminal', title: 'Terminal', isDirty: false, owner: null, creatorActorId: 'human:process' } as PanelState
    expect(savedLayoutPanel(terminal, root)).toStrictEqual(terminal)
    expect(savedLayoutPanel(editor, SERVER_ROOT)).toStrictEqual(editor)
  })
})

test('T-I-004 remaps explicit section membership across independent saved layout instances', async () => {
  const snap = snapshot([40, 640].map(x => ({
    panelType: 'editor', origin: { x, y: 100 }, size: { width: 300, height: 200 },
  })))
  const first = snap.canvas.nodes['saved-node-0']
  snap.panels.notes = { ...snap.panels['saved-panel-0'], id: 'notes' }
  if (first.dockLayout.type === 'tabs') first.dockLayout.panelIds.push('notes')
  snap.canvas.sections = [{
    id: 'source', name: 'Research', colorKey: 'purple', appearance: 'tinted',
    bounds: { x: 0, y: 0, w: 400, h: 350 }, memberNodeIds: [first.id],
  }]
  mockLayout(snap)
  const seen = new Set([first.id, 'source'])
  for (const target of [PRIMARY, TARGET]) {
    const api = ensureCanvasOpsForPanel(target).storeApi
    await loadLayoutIntoCanvas('L', WS, target, api)
    const { nodes, sections } = api.getState()
    expect(Object.keys(nodes)).toHaveLength(2)
    expect(sections).toHaveLength(1)
    const [s] = sections
    expect(s).toMatchObject({ name: 'Research', colorKey: 'purple', appearance: 'tinted' })
    expect(s.memberNodeIds).toHaveLength(1)
    const member = nodes[s.memberNodeIds[0]]
    expect(member.origin).toStrictEqual(first.origin)
    expect(member.dockLayout).toMatchObject({ type: 'tabs', panelIds: [expect.any(String), expect.any(String)] })
    expect(seen.has(s.id)).toBe(false)
    expect(seen.has(member.id)).toBe(false)
    seen.add(s.id)
    seen.add(member.id)
  }
})

test('T-U-007 T-I-005 imports a damaged layout without discarding windows or claiming foreign IDs', async () => {
  const snap = snapshot([{panelType:'editor',origin:{x:60,y:100},size:{width:200,height:180}}])
  const id = snap.canvas.nodes['saved-node-0'].id
  const valid = {
    id:'s', name:'Imported', colorKey:'teal' as const, appearance:'outline' as const,
    bounds:{x:0,y:0,w:500,h:400}, memberNodeIds:[id,id,'missing'],
  }
  snap.canvas.sections = [{...valid,id:'bad',bounds:{...valid.bounds,w:-5}},valid]
  mockLayout(snap)
  const api = ensureCanvasOpsForPanel(PRIMARY).storeApi
  await loadLayoutIntoCanvas('L',WS,PRIMARY,api)
  const {nodes,sections} = api.getState()
  expect(Object.keys(nodes)).toHaveLength(1)
  expect(sections).toHaveLength(1)
  expect(sections[0].memberNodeIds).toStrictEqual(Object.keys(nodes))
})

test('T-I-004 a dissolved section saves as an empty list and reloads without it', async () => {
  const snap = snapshot([{ panelType: 'editor', origin: { x: 40, y: 100 }, size: { width: 300, height: 200 } }])
  const first = snap.canvas.nodes['saved-node-0']
  snap.canvas.sections = [{
    id: 'source', name: 'Research', colorKey: 'purple', appearance: 'outline',
    bounds: { x: 0, y: 0, w: 400, h: 350 }, memberNodeIds: [first.id],
  }]
  mockLayout(snap)
  const api = ensureCanvasOpsForPanel(PRIMARY).storeApi
  await loadLayoutIntoCanvas('L', WS, PRIMARY, api)
  const saved = buildLayoutSnapshot(api)
  expect(saved.canvas.sections).toHaveLength(1)
  expect(saved.canvas.sections![0].memberNodeIds).toStrictEqual(Object.keys(api.getState().nodes))
  api.setState({ sections: [] })
  const dissolved = buildLayoutSnapshot(api)
  expect(dissolved.canvas.sections).toStrictEqual([])
  mockLayout(dissolved)
  await loadLayoutIntoCanvas('L', WS, TARGET, ensureCanvasOpsForPanel(TARGET).storeApi)
  expect(ensureCanvasOpsForPanel(TARGET).storeApi.getState().sections).toStrictEqual([])
})

test('T-I-005 closing a member removes it from its section in the same edit and undo restores both', async () => {
  const snap = snapshot([40, 360].map(x => ({ panelType: 'editor', origin: { x, y: 100 }, size: { width: 300, height: 200 } })))
  const ids = Object.keys(snap.canvas.nodes)
  snap.canvas.sections = [{
    id: 's', name: 'Pair', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 700, h: 350 }, memberNodeIds: ids,
  }]
  mockLayout(snap)
  const api = ensureCanvasOpsForPanel(PRIMARY).storeApi
  await loadLayoutIntoCanvas('L', WS, PRIMARY, api)
  const [keep, close] = api.getState().sections[0].memberNodeIds
  const history = api.getState().history.length
  api.getState().beginHistoryTransaction()
  api.getState().finalizeRemoveNode(close)
  api.getState().commitHistoryTransaction()
  expect(api.getState().sections[0].memberNodeIds).toStrictEqual([keep])
  expect(api.getState().history).toHaveLength(history + 1)
  api.getState().undo()
  expect(api.getState().sections[0].memberNodeIds).toStrictEqual([keep, close])
})

test('T-U-007 a layout with two locked windows on top of each other keeps both in place and surfaces the conflict', async () => {
  const snap = snapshot([0, 0, 100].map(x => ({ panelType: 'editor', origin: { x, y: 100 }, size: { width: 300, height: 200 } })))
  const [a, b, loose] = Object.keys(snap.canvas.nodes)
  snap.canvas.nodes[a].isPinned = true
  snap.canvas.nodes[b].isPinned = true
  mockLayout(snap)
  const api = ensureCanvasOpsForPanel(PRIMARY).storeApi
  await loadLayoutIntoCanvas('L', WS, PRIMARY, api)
  const { nodes } = api.getState()
  // Loaded windows get new ids; they keep their saved order.
  const [pa, pb, pl] = Object.values(nodes).sort((x, y) => x.creationIndex - y.creationIndex)
  expect([pa, pb, pl].map(n => n.isPinned ?? false)).toStrictEqual([!!snap.canvas.nodes[a].isPinned, !!snap.canvas.nodes[b].isPinned, !!snap.canvas.nodes[loose].isPinned])
  // Locked windows cannot be moved apart: both stay where they were saved, and the pair is reported.
  expect(pa.origin).toStrictEqual({ x: 0, y: 100 })
  expect(pb.origin).toStrictEqual({ x: 0, y: 100 })
  expect(pa.isPinned && pb.isPinned).toBe(true)
  expect(lockedConflict(nodes)?.map(n => n.id).sort()).toStrictEqual([pa.id, pb.id].sort())
  // The unlocked window that overlapped them is moved clear.
  expect(pl.origin).not.toStrictEqual({ x: 100, y: 100 })
})

test('T-I-005 a member moved into another section leaves its first section and has one owner; undo restores both', async () => {
  const snap = snapshot([24, 724].map(x => ({ panelType: 'editor', origin: { x, y: 68 }, size: { width: 300, height: 200 } })))
  const [m, other] = Object.keys(snap.canvas.nodes)
  snap.canvas.sections = [
    { id: 'from', name: 'From', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 348, h: 292 }, memberNodeIds: [m] },
    { id: 'to', name: 'To', colorKey: 'purple', appearance: 'outline', bounds: { x: 700, y: 0, w: 700, h: 292 }, memberNodeIds: [other] },
  ]
  mockLayout(snap)
  const api = ensureCanvasOpsForPanel(PRIMARY).storeApi
  await loadLayoutIntoCanvas('L', WS, PRIMARY, api)
  const before = api.getState()
  const [from, to] = before.sections
  const member = from.memberNodeIds[0]
  const plan = planMembership(before, [member], { x: to.bounds.x + 360, y: to.bounds.y + 68 }, to.id)!
  expect(plan).not.toBeNull()
  before.pushHistory()
  api.setState(state => ({ nodes: { ...state.nodes, [member]: { ...state.nodes[member], origin: plan.origin } }, sections: plan.sections }))
  const after = api.getState()
  expect(after.sections.find(s => s.id === from.id)!.memberNodeIds).toStrictEqual([])
  expect(after.sections.find(s => s.id === to.id)!.memberNodeIds).toStrictEqual([...to.memberNodeIds, member])
  expect(owner(after.sections, member)?.id).toBe(to.id)
  expect(after.sections.flatMap(s => s.memberNodeIds).filter(id => id === member)).toHaveLength(1)
  after.undo()
  expect(api.getState().sections).toStrictEqual(before.sections)
  expect(api.getState().nodes[member].origin).toStrictEqual(before.nodes[member].origin)
})
