// =============================================================================
// Undo/redo must version selection alongside {nodes}, and restore it
// filtered to live ids — so after an undo/redo, selectedNodeIds can never
// point at nodes that don't exist.
// =============================================================================
// Test Plan: sections-and-arranging-execution §4.5

import { beforeEach, describe, it, expect, vi, test } from 'vitest'

const closePanelWithConfirm = vi.fn().mockResolvedValue(true)
const wsPanels: Record<string, { id: string; type: string; title: string; isDirty: boolean }> = {}
vi.mock('../appStore', () => ({
  useAppStore: {
    getState: () => ({
      selectedWorkspaceId: 'ws-1',
      workspaces: [{ id: 'ws-1', panels: wsPanels }],
      addPanel: (_wsId: string, panel: { id: string }) => {
        wsPanels[panel.id] = panel as (typeof wsPanels)[string]
      },
      closePanel: (_wsId: string, panelId: string) => {
        delete wsPanels[panelId]
      },
    }),
  },
}))
vi.mock('../../lib/closePanelWithConfirm', () => ({ closePanelWithConfirm }))
vi.mock('../../../agent/renderer/attachedChatLifetime', () => ({ allowAttachedChatClose: async () => true }))
vi.mock('../../canvas/smartArrange', () => ({ relatedEdges: () => [] }))
vi.mock('../../canvas/windowTitles', () => ({ windowTitle: () => undefined }))
vi.mock('../../lib/workspace/workspaceControl', () => ({ watchingWorkspace: () => false, thisWindowWorkspaceId: () => undefined }))
vi.mock('../shortcutStore', () => ({ getResolvedShortcuts: () => ({}) }))
const notices = vi.hoisted(() => [] as string[])
vi.mock('../../ui/transientNoticeStore', async (actual) => ({ ...(await actual<object>()), showTransientNotice: (n: { lead: string }) => notices.push(n.lead) }))

import { createCanvasStore } from '../canvasStore'

beforeEach(() => {
  closePanelWithConfirm.mockReset()
  closePanelWithConfirm.mockResolvedValue(true)
  for (const id of Object.keys(wsPanels)) delete wsPanels[id]
  for (const id of ['a', 'b']) wsPanels[id] = { id, type: 'editor', title: id, isDirty: false }
})

// Invariant the whole feature exists to guarantee: every selected id is live.
function expectSelectionLive(store: ReturnType<typeof createCanvasStore>) {
  const s = store.getState()
  for (const id of s.selection) expect(s.nodes[id]).toBeDefined()
}

describe('canvas history — selection is versioned and restored filtered to live ids', () => {
  it('undo of a delete restores the deleted node AND its snapshot-time selection (live only)', async () => {
    const store = createCanvasStore()
    const a = store.getState().addNode('a', 'editor', { x: 0, y: 0 }, { width: 100, height: 80 })
    const b = store.getState().addNode('b', 'editor', { x: 200, y: 0 }, { width: 100, height: 80 })

    // Select both, then delete only A (deleteSelection deletes the selection, so
    // select just A for the delete but keep B selected first to exercise filtering).
    store.getState().selectNodes([a, b])
    expect([...store.getState().selection].sort()).toStrictEqual([a, b].sort())

    // Snapshot now has selection {a,b}. Narrow selection to A and delete it.
    store.getState().selectNodes([a])
    await store.getState().deleteSelection() // pushes history with selection {a}, then removes A
    store.getState().finalizeRemoveNode(a) // flush the exit animation

    expect(store.getState().nodes[a]).toBeUndefined()
    expect(store.getState().selection).toHaveLength(0) // delete clears selection

    // Undo: A comes back; selection restored to the snapshot ({a}), and A is live.
    store.getState().undo()
    expect(store.getState().nodes[a]).toBeDefined()
    expect([...store.getState().selection]).toStrictEqual([a])
    expectSelectionLive(store)
  })

  it('never restores a dangling id: snapshot selection {a,b} but b absent → only a survives', () => {
    const store = createCanvasStore()
    const a = store.getState().addNode('a', 'editor', { x: 0, y: 0 }, { width: 100, height: 80 })

    // Hand-craft a history entry whose selection references a node (b) not present
    // in the entry's nodes map — exactly the corruption this feature prevents.
    const entryNodes = { ...store.getState().nodes }
    store.setState({
      history: [
        {
          nodes: entryNodes,
          sections: [],
          sharedRevision: 0,
          selection: [a, 'b-deleted'],
          selectionActive: false,
        },
      ],
      future: [],
    })

    store.getState().undo()
    expect([...store.getState().selection]).toStrictEqual([a]) // b-deleted filtered out
    expectSelectionLive(store)
  })

  it('redo re-applies and keeps selection consistent (no dangling ids)', async () => {
    const store = createCanvasStore()
    const a = store.getState().addNode('a', 'editor', { x: 0, y: 0 }, { width: 100, height: 80 })

    store.getState().selectNodes([a])
    await store.getState().deleteSelection()
    store.getState().finalizeRemoveNode(a)

    store.getState().undo() // A back, selection {a}
    expect(store.getState().nodes[a]).toBeDefined()
    expect([...store.getState().selection]).toStrictEqual([a])

    store.getState().redo() // re-applies the post-delete state (A gone)
    expect(store.getState().nodes[a]).toBeUndefined()
    // Redo restores the post-delete snapshot, whose selection was empty.
    expect(store.getState().selection).toHaveLength(0)
    expectSelectionLive(store)
  })

  it('clones selection at push time — mutating the live set in place does not corrupt history', () => {
    const store = createCanvasStore()
    const a = store.getState().addNode('a', 'editor', { x: 0, y: 0 }, { width: 100, height: 80 })
    const b = store.getState().addNode('b', 'editor', { x: 200, y: 0 }, { width: 100, height: 80 })

    store.getState().selectNodes([a])
    store.getState().pushHistory() // snapshot selection {a}
    const snap = store.getState().history[store.getState().history.length - 1]

    // The snapshot must be a distinct array, not the live reference: mutating the
    // current selection in place must not leak into the recorded entry.
    expect(snap.selection).not.toBe(store.getState().selection)
    store.getState().selection.push(b) // mutate live array in place
    expect([...snap.selection]).toStrictEqual([a])

    store.getState().undo()
    expect([...store.getState().selection]).toStrictEqual([a])
    expectSelectionLive(store)
  })

  it('invariant holds across an undo/redo sequence', async () => {
    const store = createCanvasStore()
    const a = store.getState().addNode('a', 'editor', { x: 0, y: 0 }, { width: 100, height: 80 })
    const b = store.getState().addNode('b', 'editor', { x: 200, y: 0 }, { width: 100, height: 80 })

    store.getState().selectNodes([a])
    await store.getState().deleteSelection()
    store.getState().finalizeRemoveNode(a)
    store.getState().selectNodes([b])
    await store.getState().deleteSelection()

    // Walk back and forth; the invariant must hold after every step.
    store.getState().undo(); expectSelectionLive(store)
    store.getState().undo(); expectSelectionLive(store)
    store.getState().redo(); expectSelectionLive(store)
    store.getState().redo(); expectSelectionLive(store)
    store.getState().undo(); expectSelectionLive(store)
  })
})

test('T-I-003 refuses a stale undo after a peer locks the window without advancing history', () => {
  const store = createCanvasStore()
  const id = store.getState().addNode('a', 'editor', { x: 10, y: 30 })
  store.getState().pushHistory()
  store.getState().moveNode(id, { x: 20, y: 40 })
  const moved = store.getState().nodes[id]
  store.getState().applySharedNodes({ [id]: { ...moved, isPinned: true } })
  const before = store.getState()
  before.undo()
  expect(store.getState().nodes[id]).toMatchObject({ isPinned: true, origin: moved.origin })
  expect(store.getState().history).toBe(before.history)
  expect(store.getState().future).toBe(before.future)
})

test('T-U-006 restores the active section for fit after undoing dissolution', () => {
  const store = createCanvasStore()
  store.setState({ activeSectionId: 's', sections: [{
    id:'s', name:'A', bounds:{x:0,y:0,w:200,h:120}, appearance:'outline', colorKey:'blue', memberNodeIds:[],
  }] })
  store.getState().pushHistory()
  store.setState({activeSectionId:null,sections:[]})
  store.getState().undo()
  expect(store.getState().activeSectionId).toBe('s')
  store.getState().redo()
  expect(store.getState().activeSectionId).toBeNull()
})

// --- Sections and Arranging: atomic edit history (REQ-005, Spec §6.5) ---
// Test Plan: sections-and-arranging-execution §4.5

test('T-U-006 translate, resize, fit and dissolve each undo and redo as one step, and refused or cancelled edits add none', async () => {
  const { applySectionEdit, fitSection } = await import('../../canvas/sectionCommands')
  const { moveSection, resizeSection, replaceSection } = await import('../../../shared/canvasSections')
  const store = createCanvasStore(), api = store.getState()
  const a = api.addNode('a', 'editor', { x: 24, y: 68 }, { width: 300, height: 200 }, true)
  const b = api.addNode('b', 'editor', { x: 344, y: 68 }, { width: 300, height: 200 }, true)
  const far = api.addNode('c', 'editor', { x: 3000, y: 0 }, { width: 300, height: 200 }, true)
  store.setState({ sections: [{ id: 's', name: 'S', colorKey: 'teal', appearance: 'outline', bounds: { x: 0, y: 0, w: 900, h: 600 }, memberNodeIds: [a, b] }], activeSectionId: 's', history: [], future: [] })
  const scene = () => ({ nodes: store.getState().nodes, sections: store.getState().sections })
  const offsets = () => store.getState().nodes[b].origin.x - store.getState().nodes[a].origin.x
  const section = () => store.getState().sections[0]

  const steps: Array<[string, () => void]> = [
    ['translate', () => { const next = moveSection(scene(), section(), { x: 200, y: 100 })!; applySectionEdit(store, next.sections, next.nodes) }],
    ['resize', () => applySectionEdit(store, replaceSection(scene(), { ...section(), bounds: resizeSection(scene(), section(), 'se', { x: 300, y: 200 }) }))],
    ['fit', () => fitSection(store, 's')],
    ['dissolve', () => applySectionEdit(store, [], store.getState().nodes, null)],
  ]
  for (const [name, edit] of steps) {
    const before = scene()
    const length = store.getState().history.length
    edit()
    const after = scene()
    expect(after, name).not.toStrictEqual(before)
    expect(store.getState().history, name).toHaveLength(length + 1)
    store.getState().undo()
    expect(scene(), name).toStrictEqual(before)
    expect(offsets(), name).toBe(320)
    store.getState().redo()
    expect(scene(), name).toStrictEqual(after)
  }

  // Refused: a section covering a bystander is blocked and records nothing.
  const length = store.getState().history.length
  const blocked = { id: 'x', name: 'X', colorKey: 'red' as const, appearance: 'outline' as const, bounds: { x: 2900, y: -100, w: 600, h: 500 }, memberNodeIds: [] }
  expect(applySectionEdit(store, [blocked])).toBe(false)
  expect(notices.length).toBeGreaterThan(0)
  // Cancelled naming (prompt closed without saving) and camera moves record nothing either.
  store.setState({ sectionPrompt: { ids: [far] } })
  store.setState({ sectionPrompt: null })
  store.getState().setZoomAndOffset(0.5, { x: 10, y: 10 })
  expect(store.getState().history).toHaveLength(length)
})

test('T-I-003 a fresh local edit invalidates redo, and a peer edit blocks a stale redo without consuming it', () => {
  const store = createCanvasStore()
  const id = store.getState().addNode('a', 'editor', { x: 10, y: 30 })
  store.getState().pushHistory()
  store.getState().moveNode(id, { x: 400, y: 30 })
  store.getState().undo()
  expect(store.getState().future).toHaveLength(1)
  // A fresh edit clears the redo stack.
  store.getState().pushHistory()
  store.getState().moveNode(id, { x: 10, y: 600 })
  expect(store.getState().future).toHaveLength(0)
  // Undo again, then a peer change arrives: redo is refused and kept.
  store.getState().undo()
  const future = store.getState().future
  const node = store.getState().nodes[id]
  store.getState().applySharedNodes({ [id]: { ...node, isPinned: true } })
  store.getState().redo()
  expect(store.getState().future).toBe(future)
  expect(store.getState().nodes[id]).toMatchObject({ isPinned: true, origin: node.origin })
})
